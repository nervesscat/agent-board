import { Link, type LinkProps } from '@tanstack/react-router'
import { ArrowLeft } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { useWayBack } from '#/components/Breadcrumbs'
import { buttonVariants } from '#/components/ui/button'
import { LAST_MODULE, backTarget } from '#/lib/lastModule'
import { textOfChoice, useProjectChoice, useProjects } from '#/lib/project'
import { useRemembered } from '#/lib/remembered'
import { NEW_START } from '#/lib/trail'
import { useHydrated } from '#/lib/useHydrated'
import { cn } from 'cn'

/**
 * The first thing on Settings and Connect an agent, which sit outside every project: back to the page of
 * the selected project the browser was last on, or to the new project's Overview when the project was
 * changed since (`backTarget`). Opened by a link on another page, the top bar has the way back to that one instead.
 */
export function BackToModule() {
  const { t } = useTranslation()
  const { isPending } = useProjects()
  const project = textOfChoice(useProjectChoice())
  const last = useRemembered(LAST_MODULE)
  // The projects can answer before this part of the page hydrates: the link waits for hydration, so the
  // first render matches the server's, which had no projects.
  const hydrated = useHydrated()
  // Its row is always there, so the title does not move when the projects have loaded.
  const followed = useWayBack() !== null
  const target = !hydrated || isPending || followed ? null : backTarget(project, last)
  return (
    <div className="min-h-8">
      {target && (
        <Link
          {...({
            to: target.to,
            params: target.params,
            search: target.search,
            hash: target.hash,
            state: NEW_START,
          } as unknown as LinkProps)}
          className={cn(buttonVariants({ variant: 'ghost', size: 'sm' }), '-ml-2.5 text-muted-foreground')}
        >
          <ArrowLeft />
          {t('backToModule.back', { label: target.label })}
        </Link>
      )}
    </div>
  )
}
