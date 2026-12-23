import { createFileRoute, useRouter } from '@tanstack/react-router'
import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'

import { DelayedLoading } from '#/components/Loading'
import { Summary, SummarySkeleton } from '#/components/Summary'
import { useProjectChoice, useRememberedProject } from '#/lib/project'
import { whenArrived } from '#/lib/remembered'
import { useHydrated } from '#/lib/useHydrated'

// ?project= is the project picked, or all for All projects. A visit that names none takes the choice this
// browser remembers (below).
export const Route = createFileRoute('/')({
  component: Home,
  validateSearch: z.object({ project: z.string().min(1).optional().catch(undefined) }),
})

function Home() {
  const { t } = useTranslation()
  const router = useRouter()
  const navigate = Route.useNavigate()
  const { project: named } = Route.useSearch()
  const hydrated = useHydrated()
  const remembered = useRememberedProject()
  const choice = useProjectChoice()
  const addressNames = named !== undefined
  // The remembered choice goes into the address once the page has arrived, so a reload, a share and Back
  // keep it. The first render sees nothing remembered (hydration), so this waits for the hydrated render.
  useEffect(() => {
    if (!hydrated || addressNames || remembered === null) return
    return whenArrived(router, () => navigate({ to: '/', search: { project: remembered }, replace: true }))
  }, [hydrated, addressNames, remembered])
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{t('shell.home')}</h1>
        {/* Blank until the choice is known, so a remembered project's page does not say "every project" first. */}
        <p className="min-h-5 text-sm text-muted-foreground">
          {choice.kind === 'pending'
            ? null
            : choice.kind === 'project'
              ? t('projectNav.homeProjectText')
              : t('projectNav.homeText')}
        </p>
      </div>
      {choice.kind === 'pending' ? (
        <DelayedLoading label={t('loading.tickets')}>
          <SummarySkeleton />
        </DelayedLoading>
      ) : choice.kind === 'project' ? (
        <Summary projectId={Number(choice.id)} />
      ) : (
        <Summary />
      )}
    </div>
  )
}
