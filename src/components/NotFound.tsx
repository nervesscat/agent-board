import { Link, useParams } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import { buttonVariants } from '#/components/ui/button'
import { boardLabel, leadKindOf } from '#/lib/kindWords'
import { useProject } from '#/lib/project'

/**
 * An address that leads nowhere: what does not exist, why that may be, and the ways on. A ticket or a project
 * that was deleted is still in the browser's history, in a post's link and in a bookmark.
 */
export function NotFound({ what }: { what: 'page' | 'project' | 'ticket' }) {
  const { t } = useTranslation()
  const { id } = useParams({ strict: false }) as { id?: string }
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">{t(`notFound.${what}`)}</h1>
        <p className="text-sm text-muted-foreground">{t(`notFound.${what}Text`)}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        {id && what !== 'project' && <BoardLink id={id} />}
        <Link to="/" className={buttonVariants({ variant: 'outline' })}>
          {t('shell.home')}
        </Link>
      </div>
    </div>
  )
}

/** The way back to the project's tickets, by the name its board has. */
function BoardLink({ id }: { id: string }) {
  const { t } = useTranslation()
  const { data: project } = useProject(id)
  return (
    <Link to="/projects/$id/features" params={{ id }} className={buttonVariants({ variant: 'outline' })}>
      {boardLabel(leadKindOf(project?.kinds, project?.principalKind), t)}
    </Link>
  )
}
