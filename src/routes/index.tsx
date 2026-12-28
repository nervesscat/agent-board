import { createFileRoute, useRouter } from '@tanstack/react-router'
import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'

import { DelayedLoading } from '#/components/Loading'
import { ProjectShell } from '#/components/ProjectSidebar'
import { PhoneGettingStarted, Summary, SummarySkeleton } from '#/components/Summary'
import {
  ALL_PROJECTS,
  rememberCurrentProject,
  scopeOfChoice,
  textOfChoice,
  useProjectChoice,
  useProjects,
  useRememberedProject,
} from '#/lib/project'
import { forget, whenArrived } from '#/lib/remembered'
import { LAST_MODULE } from '#/lib/lastModule'
import { type Scope, formatScope, onlyProject, parseScope } from '#/lib/scope'
import { useHydrated } from '#/lib/useHydrated'

/** The address's form of a choice: a project's id as a number (the router quotes a numeric string), else its text. */
export const addressOf = (scope: Scope): string | number => onlyProject(scope) ?? formatScope(scope)

// ?project= is what is picked: a project's id, several (3,7), or all for All projects. A visit that names none
// takes the choice this browser remembers (below).
export const Route = createFileRoute('/')({
  component: Home,
  validateSearch: (search: Record<string, unknown>): { project?: string | number } => {
    const scope = parseScope(search.project)
    return scope ? { project: addressOf(scope) } : {}
  },
})

function Home() {
  const { t } = useTranslation()
  const router = useRouter()
  const navigate = Route.useNavigate()
  const { project: named } = Route.useSearch()
  const hydrated = useHydrated()
  const remembered = useRememberedProject()
  const choice = useProjectChoice()
  const { data: projects, isFetching } = useProjects()
  const addressNames = named !== undefined
  const namesSeveral = typeof named === 'string' && named !== ALL_PROJECTS
  // The remembered choice goes into the address once the page has arrived, so a reload, a share and Back
  // keep it. The first render sees nothing remembered (hydration), so this waits for the hydrated render.
  useEffect(() => {
    if (!hydrated || addressNames || remembered === null) return
    return whenArrived(router, () => {
      const scope = parseScope(remembered)
      // The hash stays: a link to Home's own section (the top bar's Getting started) names one.
      if (scope) navigate({ to: '/', search: { project: addressOf(scope) }, hash: true, replace: true })
    })
  }, [hydrated, addressNames, remembered])
  const picked = textOfChoice(choice)
  const several = choice.kind === 'several' || choice.kind === 'all'
  // A list one of whose projects is gone goes on as the ones left.
  const stale = !isFetching && projects && picked && typeof named === 'string' && named !== picked
  useEffect(() => {
    const scope = parseScope(picked)
    if (stale && scope)
      navigate({ to: '/', search: { project: addressOf(scope) }, hash: true, replace: true })
  }, [stale, picked])
  // A link to several projects picks them, as their own pages do: a ticket opened from here then keeps them. A
  // link to one is a look at it, and is not remembered.
  useEffect(() => {
    if (addressNames && several && picked) rememberCurrentProject(picked)
  }, [addressNames, several, picked])
  // Settings and Connect an agent come back here, not to an earlier page of the same projects.
  useEffect(() => {
    if (several) forget(LAST_MODULE)
  }, [several])
  const scope = scopeOfChoice(choice)
  const body = (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{t('shell.home')}</h1>
        {/* Blank until the choice is known, so a remembered project's page does not say "every project" first. */}
        {namesSeveral ? null : (
          <p className="min-h-5 text-sm text-muted-foreground">
            {choice.kind === 'pending' || choice.kind === 'several'
              ? null
              : choice.kind === 'project'
                ? t('projectNav.homeProjectText')
                : t('projectNav.homeText')}
          </p>
        )}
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
        <Summary scope={scope?.kind === 'some' ? formatScope(scope) : undefined} />
      )}
    </div>
  )
  // A board with no project has no pages to go to.
  if (hydrated && projects?.length === 0) return body
  return (
    <ProjectShell id={picked ?? (named === undefined ? ALL_PROJECTS : String(named))}>{body}</ProjectShell>
  )
}
