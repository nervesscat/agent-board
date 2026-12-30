import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import type { TFunction } from 'i18next'
import { ChevronRight } from 'lucide-react'
import { type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { AgentAvatar } from '#/components/AgentAvatar'
import { Empty } from '#/components/Empty'
import { DelayedLoading } from '#/components/Loading'
import { PAGE_TITLE } from '#/components/PageTitle'
import { MODULES } from '#/components/ProjectSidebar'
import { LeftOut, ScopeErrors } from '#/components/Scope'
import { Button } from '#/components/ui/button'
import { Skeleton } from '#/components/ui/skeleton'
import { errorMessage, get, type Combined, type ProjectHoldings } from '#/lib/api'
import { ago } from '#/lib/format'
import { layoutLabel } from '#/lib/layout'
import { DEFAULT_WORKFLOW_PRESET, isWorkflowPreset } from '#/lib/workflow'

/** The menu pages that belong to one project: with several picked, each lists them. */
type OwnPage = 'nav.agents' | 'nav.workflow' | 'nav.repositories' | 'nav.folders' | 'nav.instructions'

/** What the project has on the page, in a line; null when that is nothing, or the workflow every project starts with. */
function holds(page: OwnPage, p: ProjectHoldings, t: TFunction): ReactNode {
  switch (page) {
    case 'nav.agents':
      return p.agents.length ? (
        <span className="flex flex-wrap gap-x-3 gap-y-1">
          {p.agents.map((a) => (
            <span key={a.id} className="inline-flex min-w-0 items-center gap-1">
              <AgentAvatar agent={a} />
              <span className="min-w-0 truncate">{a.name}</span>
            </span>
          ))}
        </span>
      ) : null
    case 'nav.workflow':
      if (p.workflow.id === DEFAULT_WORKFLOW_PRESET) return null
      return isWorkflowPreset(p.workflow.id) ? t(`workflowPresets.${p.workflow.id}.label`) : p.workflow.name
    case 'nav.repositories':
      return p.repos.map((r) => r.name).join(', ') || null
    case 'nav.folders':
      return p.folders.map((f) => f.name).join(', ') || null
    case 'nav.instructions':
      if (p.instructions.empty) return null
      return p.instructions.changedAt
        ? t('scope.changed', { when: ago(p.instructions.changedAt) })
        : t('scope.written')
  }
}

/** A page that belongs to one project, with several picked: a row for each, opening that project's own. */
export function ProjectsPage({ scope, page }: { scope: string; page: OwnPage }) {
  const { t } = useTranslation()
  const { data, error, refetch } = useQuery({
    queryKey: ['project', scope, page],
    queryFn: () => get<Combined<ProjectHoldings>>(`/api/projects/${scope}?page=${page}`),
  })
  return (
    <div className="max-w-3xl space-y-4">
      <div className="flex items-center gap-1.5">
        <h1 className={PAGE_TITLE}>{layoutLabel(page, t)}</h1>
        <LeftOut head={data} />
      </div>
      <ScopeErrors head={data} />
      {error && (
        <p role="alert" className="flex flex-wrap items-center gap-2 text-sm break-words text-destructive">
          {errorMessage(error)}
          <Button variant="outline" size="sm" onClick={() => void refetch()}>
            {t('ticketList.retry')}
          </Button>
        </p>
      )}
      {data?.items.length === 0 ? (
        <Empty>{t('projectSwitcher.noMatch')}</Empty>
      ) : data ? (
        <ul className="divide-y rounded-md border">
          {data.items.map((p) => {
            const held = holds(page, p, t)
            return (
              <li key={p.id}>
                <Link
                  to={MODULES[page]}
                  params={{ id: String(p.id) }}
                  className="flex min-h-11 min-w-0 items-center gap-3 px-3 py-2.5 hover:bg-muted/50"
                >
                  <span className="min-w-0 flex-1 space-y-1">
                    <span className="block truncate text-sm font-medium">{p.name}</span>
                    {held && <span className="block text-xs break-words text-muted-foreground">{held}</span>}
                  </span>
                  <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                </Link>
              </li>
            )
          })}
        </ul>
      ) : (
        !error && (
          <DelayedLoading label={t('loading.projects')}>
            <ul aria-hidden className="divide-y rounded-md border">
              {[0, 1, 2].map((i) => (
                <li key={i} className="flex min-h-11 items-center px-3">
                  <Skeleton className="h-4 w-1/3" />
                </li>
              ))}
            </ul>
          </DelayedLoading>
        )
      )}
    </div>
  )
}
