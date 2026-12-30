import { Link, createFileRoute } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import { InfoTip } from '#/components/InfoTip'
import { DelayedLoading } from '#/components/Loading'
import { ProjectFolders } from '#/components/ProjectFolders'
import { Button } from '#/components/ui/button'
import { Skeleton } from '#/components/ui/skeleton'
import { ProjectsPage } from '#/components/ProjectsPage'
import { isCombined } from '#/lib/combined'
import { errorMessage } from '#/lib/api'
import { hasGitSide } from '#/lib/kinds'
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
  return (
    <div className="max-w-3xl space-y-6">
      <div className="flex items-center gap-1">
        <h1 className="text-xl font-semibold tracking-tight">{t('projectSettings.folders.title')}</h1>
        <InfoTip
          label={t('infoTip.about', { name: t('projectSettings.folders.title') })}
          text={t('projectSettings.folders.description')}
        />
      </div>
      {!hydrated || isLoading ? (
        <DelayedLoading label={t('loading.folders')}>
          <div aria-hidden className="space-y-2">
            {[0, 1].map((i) => (
              <Skeleton key={i} className="h-14" />
            ))}
          </div>
        </DelayedLoading>
      ) : project && hasGitSide(project.kinds) ? (
        <div className="space-y-3 rounded-lg border p-4 text-sm">
          <p className="text-muted-foreground">{t('folders.software')}</p>
          <Button
            variant="outline"
            size="sm"
            render={<Link to="/projects/$id/repositories" params={{ id }} />}
          >
            {t('layoutEditor.element.nav.repositories')}
          </Button>
        </div>
      ) : project ? (
        <ProjectFolders
          key={`folders-${id}`}
          projectId={id}
          folders={project.folders}
          workFolder={project.workFolder}
        />
      ) : isError ? (
        <p className="text-sm text-destructive">{errorMessage(error)}</p>
      ) : null}
    </div>
  )
}
