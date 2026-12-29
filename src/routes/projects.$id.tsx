import { useQuery } from '@tanstack/react-query'
import { Outlet, createFileRoute, redirect, useParams, useRouter } from '@tanstack/react-router'
import { useEffect, useRef } from 'react'

import { NotFound } from '#/components/NotFound'
import { ProjectShell } from '#/components/ProjectSidebar'
import { isMissing } from '#/lib/api'
import { isCombined } from '#/lib/combined'
import { LAST_MODULE, encodeModule } from '#/lib/lastModule'
import {
  rememberCurrentProject,
  textOfChoice,
  useProject,
  useProjectChoice,
  useProjects,
  useRememberedProject,
} from '#/lib/project'
import { openingFrame } from '#/lib/projectFrame'
import { remember } from '#/lib/remembered'
import { existingScope, formatScope, inScope, parseScope } from '#/lib/scope'
import { ticketQuery } from '#/lib/ticketQuery'
import { useHydrated } from '#/lib/useHydrated'

/** The same page for other projects: only the scope in its path changes. */
const forScope = (pathname: string, id: string) => pathname.replace(/^(.*?\/projects\/)[^/]+/, `$1${id}`)

// `$id` is a scope (`#/lib/scope`): a project (12), several (3,7) or all.
export const Route = createFileRoute('/projects/$id')({
  // One form for each choice, so what a page remembers per projects is found again: 7,3 and 3,3,7 are 3,7,
  // and a list of one project is that project.
  beforeLoad: ({ params, location }) => {
    const scope = parseScope(params.id)
    const id = scope && formatScope(scope)
    if (id && id !== params.id)
      throw redirect({
        to: forScope(location.pathname, id),
        search: location.search,
        hash: location.hash || undefined,
        replace: true,
      } as never)
  },
  loader: ({ params, context }) =>
    isCombined(params.id) ? null : openingFrame(params.id, context.queryClient),
  // Only for the opening: what the browser reads of the project comes after it, and wins.
  staleTime: Infinity,
  component: ProjectLayout,
  notFoundComponent: () => <NotFound what="page" />,
})

function ProjectLayout() {
  const { id } = Route.useParams()
  // The ticket's own route has it, below this one.
  const { ticketId } = useParams({ strict: false }) as { ticketId?: string }
  const router = useRouter()
  const hydrated = useHydrated()
  // What is picked: the address's, but for a ticket opened from the list of several projects, which keeps them.
  const choice = useProjectChoice()
  const remembered = useRef<string | null>(null)
  remembered.current = useRememberedProject()
  const onTicket = ticketId !== undefined
  // A link that names no project (the old `/daily`) opens this one.
  useEffect(() => {
    if (!hydrated) return
    const picked = remembered.current
    if (onTicket && picked && isCombined(picked) && inScope(parseScope(picked), Number(id))) return
    rememberCurrentProject(id)
    // What another tab remembers since is its own: this page remembers its projects as it opens.
  }, [id, onTicket, hydrated])
  // A project of the list that is gone leaves the address; with none left it says what a missing project does.
  const { data: projects, isFetching } = useProjects()
  useEffect(() => {
    if (!projects || isFetching || !isCombined(id)) return
    const left = existingScope(parseScope(id), projects)
    if (!left || formatScope(left) === id) return
    const { pathname, search, hash } = router.state.location
    void router.navigate({
      to: forScope(pathname, formatScope(left)),
      search,
      hash: hash || undefined,
      replace: true,
    } as never)
  }, [projects, isFetching, id, router])
  // The page the project is on now, for the back button of Settings and Connect an agent.
  useEffect(() => {
    const keep = () => {
      const { pathname, search, hash } = router.state.location
      const saved = encodeModule({ pathname, search: search as Record<string, unknown>, hash })
      if (saved) remember(LAST_MODULE, saved)
    }
    keep()
    return router.subscribe('onResolved', keep)
  }, [router])
  const { error } = useProject(id)
  // A link to a ticket whose repo moved to another project outlives the project it names: the ticket goes on to its
  // own (its page does that), and only when it is gone too is there nothing here.
  const ticket = useQuery({ ...ticketQuery(ticketId ?? ''), enabled: onTicket && isMissing(error) })
  const gone = isCombined(id)
    ? projects !== undefined && !isFetching && existingScope(parseScope(id), projects) === null
    : isMissing(error) && (!onTicket || isMissing(ticket.error))
  // No menu then: every page of it would be a page of a project that is not there.
  if (gone) return <NotFound what="project" />
  return (
    <ProjectShell id={textOfChoice(choice) ?? id}>
      <Outlet />
    </ProjectShell>
  )
}
