import { Link, createFileRoute } from '@tanstack/react-router'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { InfoTip } from '#/components/InfoTip'
import { LoadFailed } from '#/components/LoadProblem'
import { DelayedLoading } from '#/components/Loading'
import { PAGE_TITLE } from '#/components/PageTitle'
import { ProjectFolders } from '#/components/ProjectFolders'
import { buttonVariants } from '#/components/ui/button'
import { Skeleton } from '#/components/ui/skeleton'
import { ProjectsPage } from '#/components/ProjectsPage'
import { isCombined } from '#/lib/combined'
import { hasGitSide } from '#/lib/kinds'
import { layoutLabel } from '#/lib/layout'
import { useProject } from '#/lib/project'
import { useHydrated } from '#/lib/useHydrated'

export const Route = createFileRoute('/projects/$id/folders')({ component: FoldersRoute })

function FoldersRoute() {
  const { id } = Route.useParams()
  return isCombined(id) ? <ProjectsPage scope={id} page="nav.folders" /> : <Folders />
}

/**
 * The plain folders this project's work is kept in. A project with a software kind has none: its work is
 * in its repositories, so the page points there instead.
 */
function Folders() {
  const { t } = useTranslation()
  const { id } = Route.useParams()
  const { data: project, isLoading, isError, error } = useProject(id)
  const hydrated = useHydrated()
  // The page's title, with what adds to it on the same line, as on Team and Repositories.
  const head = (action?: ReactNode) => (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-1">
        <h1 className={PAGE_TITLE}>{layoutLabel('nav.folders', t)}</h1>
        <InfoTip
          label={t('infoTip.about', { name: t('projectSettings.folders.title') })}
          text={t('projectSettings.folders.description')}
        />
      </div>
      {action}
    </div>
  )
  if (hydrated && project && !hasGitSide(project.kinds))
    return (
      <ProjectFolders
        key={`folders-${id}`}
        head={head}
        projectId={id}
        folders={project.folders}
        workFolder={project.workFolder}
      />
    )
  return (
    <div className="max-w-3xl space-y-4">
      {head()}
      {!hydrated || isLoading ? (
        <DelayedLoading label={t('loading.folders')}>
          <div aria-hidden className="space-y-2">
            {[0, 1].map((i) => (
              <div key={i} className="space-y-3 rounded-lg border p-3">
                <Skeleton className="h-4 w-1/3" />
                <Skeleton className="h-3 w-1/2" />
              </div>
            ))}
          </div>
        </DelayedLoading>
      ) : project ? (
        <div className="space-y-3 rounded-lg border p-4 text-sm">
          <p className="text-muted-foreground">{t('folders.software')}</p>
          <Link
            to="/projects/$id/repositories"
            params={{ id }}
            className={buttonVariants({ variant: 'outline', size: 'sm' })}
          >
            {t('layoutEditor.element.nav.repositories')}
          </Link>
        </div>
      ) : isError ? (
        <LoadFailed error={error} />
      ) : null}
    </div>
  )
}
