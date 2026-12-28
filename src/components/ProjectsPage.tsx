import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ChevronRight } from 'lucide-react'
import { type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { AgentAvatar } from '#/components/AgentAvatar'
import { Empty } from '#/components/Empty'
import { DelayedLoading } from '#/components/Loading'
import { MODULES } from '#/components/ProjectSidebar'
import { LeftOut, ScopeErrors } from '#/components/Scope'
import { Button } from '#/components/ui/button'
import { Skeleton } from '#/components/ui/skeleton'
import { errorMessage, get, type Combined, type ProjectHoldings } from '#/lib/api'
import { ago } from '#/lib/format'
import { layoutLabel } from '#/lib/layout'
import { isWorkflowPreset } from '#/lib/workflow'

/** The menu pages that belong to one project: with several picked, each lists them. */
type OwnPage = 'nav.agents' | 'nav.workflow' | 'nav.repositories' | 'nav.folders' | 'nav.instructions'

/** Names in a line, or that there is none. */
function Names({ names }: { names: string[] }) {
  const { t } = useTranslation()
  return names.length ? names.join(', ') : t('scope.none')
}

/** What the project has on the page, in a line. */
function Holds({ page, p }: { page: OwnPage; p: ProjectHoldings }): ReactNode {
  const { t } = useTranslation()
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
      ) : (
        t('scope.none')
      )
    case 'nav.workflow':
      return isWorkflowPreset(p.workflow.id) ? t(`workflowPresets.${p.workflow.id}.label`) : p.workflow.name
    case 'nav.repositories':
      return <Names names={p.repos.map((r) => r.name)} />
    case 'nav.folders':
      return <Names names={p.folders.map((f) => f.name)} />
    case 'nav.instructions':
      return p.instructions.changedAt
        ? t('scope.changed', { when: ago(p.instructions.changedAt) })
        : t(p.instructions.empty ? 'scope.none' : 'scope.written')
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
        <h1 className="text-xl font-semibold tracking-tight">{layoutLabel(page, t)}</h1>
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
          {data.items.map((p) => (
            <li key={p.id}>
              <Link
                to={MODULES[page]}
                params={{ id: String(p.id) }}
                className="flex min-h-11 min-w-0 items-center gap-3 px-3 py-2.5 hover:bg-muted/50"
              >
                <span className="min-w-0 flex-1 space-y-1">
                  <span className="block truncate text-sm font-medium">{p.name}</span>
                  <span className="block text-xs break-words text-muted-foreground">
                    <Holds page={page} p={p} />
                  </span>
                </span>
                <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        !error && (
          <DelayedLoading label={t('loading.projects')}>
            <ul aria-hidden className="divide-y rounded-md border">
              {[0, 1, 2].map((i) => (
                <li key={i} className="space-y-2 px-3 py-3">
                  <Skeleton className="h-4 w-1/3" />
                  <Skeleton className="h-3 w-1/2" />
                </li>
              ))}
            </ul>
          </DelayedLoading>
        )
      )}
    </div>
  )
}
