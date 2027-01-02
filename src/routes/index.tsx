import { createFileRoute, useRouter } from '@tanstack/react-router'
import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { cn } from 'cn'

import { DelayedLoading } from '#/components/Loading'
import { PAGE_TITLE } from '#/components/PageTitle'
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
import { anyProject } from '#/lib/projectFrame'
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
  loader: ({ context }) => anyProject(context.queryClient),
})

function Home() {
  const { t } = useTranslation()
  const router = useRouter()
  const navigate = Route.useNavigate()
  const { project: named } = Route.useSearch()
  const any = Route.useLoaderData()
  const hydrated = useHydrated()
  const remembered = useRememberedProject()
  const choice = useProjectChoice()
  const { data: projects, isFetching } = useProjects()
  const addressNames = named !== undefined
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
  // The one project of the address is gone: this page shows every project then, and says so, for its menu too.
  const gone = !isFetching && projects && projects.length > 0 && choice.kind === 'none' && named !== undefined
  useEffect(() => {
    if (gone) navigate({ to: '/', search: { project: ALL_PROJECTS }, hash: true, replace: true })
  }, [gone])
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
      <h1 className={cn(PAGE_TITLE, 'mb-4')}>{t('shell.home')}</h1>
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
  // A board with no project has no pages to go to: the server says so for the first paint.
  if (hydrated && projects ? projects.length === 0 : !any) return body
  return (
    <ProjectShell id={picked ?? (named === undefined ? ALL_PROJECTS : String(named))}>{body}</ProjectShell>
  )
}
