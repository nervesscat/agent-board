import { createFileRoute, useRouter } from '@tanstack/react-router'
import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'

import { DelayedLoading } from '#/components/Loading'
import { PhoneGettingStarted, Summary, SummarySkeleton } from '#/components/Summary'
import { ALL_PROJECTS, useProjectChoice, useRememberedProject } from '#/lib/project'
import { whenArrived } from '#/lib/remembered'
import { useHydrated } from '#/lib/useHydrated'

// ?project= is the project picked (its id, a number: the router quotes a numeric string in an address), or
// all for All projects. A visit that names none takes the choice this browser remembers (below).
export const Route = createFileRoute('/')({
  component: Home,
  validateSearch: z.object({
    project: z
      .union([z.literal(ALL_PROJECTS), z.coerce.number().int().positive()])
      .optional()
      .catch(undefined),
  }),
})

/** The address's form of a remembered choice: 'all', or the project's id as a number. Null for anything else. */
const addressOf = (remembered: string): typeof ALL_PROJECTS | number | null =>
  remembered === ALL_PROJECTS ? ALL_PROJECTS : /^\d+$/.test(remembered) ? Number(remembered) : null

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
    return whenArrived(router, () => {
      const project = addressOf(remembered)
      // The hash stays: a link to Home's own section (the top bar's Getting started) names one.
      if (project !== null) navigate({ to: '/', search: { project }, hash: true, replace: true })
    })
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
        <>
          <PhoneGettingStarted />
          <Summary projectId={Number(choice.id)} />
        </>
      ) : (
        <Summary />
      )}
    </div>
  )
}
