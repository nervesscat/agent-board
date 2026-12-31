import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ArrowDown, Scale } from 'lucide-react'
import { type ReactNode, memo, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ComplexitySelect } from '#/components/Complexity'
import { CHART_ROOM, ChartButtonPlace } from '#/components/DecisionChart'
import { LoadProblem, SLOW_LOAD_MS } from '#/components/LoadProblem'
import { NeedsStatus } from '#/components/Needs'
import { RowProjectName } from '#/components/Scope'
import { StatusSelect } from '#/components/StatusSelect'
import { TicketLine } from '#/components/TicketLine'
import { TicketSkeleton } from '#/components/TicketSkeleton'
import { Label } from '#/components/ui/label'
import { ApiError, errorMessage } from '#/lib/api'
import { boardLabel, leadKindOf } from '#/lib/kindWords'
import { type Layout, defaultLayout } from '#/lib/layout'
import { textOfChoice, useProject, useProjectChoice, useProjects } from '#/lib/project'
import { useScopeView } from '#/lib/scopeView'
import { cn } from '#/lib/utils'
import { ticketQuery, useKnownTicket } from '#/lib/ticketQuery'
import { useDelayedFlag } from '#/lib/useDelayedFlag'
import { useHydrated } from '#/lib/useHydrated'

/**
 * A ticket's page from the press that opens it until the ticket is here. Its number shows at once, and its
 * title, line and stage where a list on this browser has them, in the places the page keeps for them; the
 * cards under them are placeholders once the wait is felt. The ticket before it is never shown meanwhile.
 */
export const TicketArriving = memo(function TicketArriving({
  projectId,
  ticketId,
  layout,
  laneFeed = false,
  error,
  codeless = false,
  steps,
}: {
  projectId: string
  ticketId: string
  layout?: Layout
  /** The page reads the ticket with its lanes' posts folded in. */
  laneFeed?: boolean
  /** Why the ticket could not be read. */
  error?: unknown
  /** The page's own code is not here yet either. */
  codeless?: boolean
  /** The way to the tickets before and after it, where the page has it. */
  steps?: ReactNode
}) {
  const { t: tr } = useTranslation()
  const client = useQueryClient()
  // Read after mount: the project or a list may answer before React has hydrated this page, and what is drawn
  // from it would not match the page the server sent, which had neither.
  const hydrated = useHydrated()
  const { data: loaded } = useProject(projectId)
  // Opened from a page of several projects, the project is known from their list before it is read itself.
  const { data: projects } = useProjects()
  // Back to the list it was opened from, as on the ticket's own page (Breadcrumbs).
  const list = textOfChoice(useProjectChoice()) ?? projectId
  const { lead, nameOf } = useScopeView(list)
  const listed = useKnownTicket(projectId, ticketId)
  const project = hydrated ? (loaded ?? projects?.find((p) => String(p.id) === projectId)) : undefined
  const known = hydrated ? listed : undefined
  // Here already, it is only being drawn: nothing to say about a load.
  const { data: here } = useQuery({ ...ticketQuery(ticketId, laneFeed), enabled: false })
  const levelId = useId()
  // As the page itself decides it: a lane and a PR's ticket have no chart of their own.
  const hasChart = known?.parentId === null && !known.prId
  const [asked, setAsked] = useState(0)
  const waiting = !error && (!here || codeless)
  const slow = useDelayedFlag(waiting)
  const stuck = useDelayedFlag(waiting, SLOW_LOAD_MS, asked)
  const retry = async () => {
    setAsked((n) => n + 1)
    // A browser asks for a piece of code once: the page itself is loaded again, with what did come kept.
    if (codeless) return window.location.reload()
    const query = ticketQuery(ticketId, laneFeed)
    // The one that stands still is given up first: asked again beside it, both would wait. Fetched rather than
    // refetched: nothing on the page may have asked for it yet, only the link that was pressed.
    await client.cancelQueries({ queryKey: query.queryKey, exact: true })
    await client.fetchQuery(query).catch(() => {})
  }
  // An answer that will be the same next time (no such ticket) is said as it is.
  const final = error instanceof ApiError && error.status < 500
  return (
    // As tall as the window: the page's end does not come up while its cards are on their way.
    <div className="flex min-h-dvh flex-col gap-6" data-slot="ticket-arriving">
      <nav
        aria-label={tr('ticketPage.breadcrumb')}
        className="flex flex-wrap items-center gap-1 text-sm text-muted-foreground"
      >
        <Link to="/projects/$id/features" params={{ id: list }} className="hover:text-foreground">
          {boardLabel(hydrated ? lead : leadKindOf(undefined, undefined), tr)}
        </Link>
        <RowProjectName name={nameOf(Number(projectId))} className="shrink-0" />
      </nav>
      {/* The page's own header, in the same places: what is known now stays where it is as the rest comes. */}
      <header className="relative -mt-6 -mb-2 flex flex-wrap items-start gap-3 pt-6 pb-2">
        <div className={cn('min-w-48 flex-1', hasChart && CHART_ROOM)}>
          <h1 className="text-xl font-semibold tracking-tight wrap-anywhere">
            <span className="text-muted-foreground">#{ticketId}</span> {known?.title}
          </h1>
          {known?.createdAt && known.createdBy !== undefined && known.updatedAt ? (
            <TicketLine createdBy={known.createdBy} createdAt={known.createdAt} updatedAt={known.updatedAt} />
          ) : (
            <div className="mt-1 h-4" />
          )}
        </div>
        {known?.status && project && (
          // The controls beside the title as they will be, not to be used yet: the stage keeps its place.
          <div inert className="flex min-w-0 flex-wrap items-center gap-2">
            {known.needs && known.projectId !== undefined && (
              <NeedsStatus t={{ needs: known.needs, projectId: known.projectId }} />
            )}
            {Boolean(known.decisions) && (
              <span className="inline-flex h-7 items-center gap-1 rounded-md bg-amber-500/10 px-2 text-xs font-medium text-amber-800 dark:text-amber-400">
                <Scale className="size-3.5" /> {tr('ticketBoard.decisions', { count: known.decisions })}
                <ArrowDown className="size-3.5" />
              </span>
            )}
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <StatusSelect
                label={tr('ticketBoard.stage')}
                stages={project.stages}
                value={known.status}
                onChange={() => {}}
                className="min-w-0"
              />
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                {hasChart && <ChartButtonPlace />}
                {known.complexity && (
                  <div className="flex items-center gap-1.5">
                    <Label
                      htmlFor={levelId}
                      className="text-xs font-normal text-muted-foreground max-sm:sr-only"
                    >
                      {tr('newTicket.complexity')}
                    </Label>
                    <ComplexitySelect id={levelId} value={known.complexity} onChange={() => {}} />
                  </div>
                )}
                {!known.prId && <div className="size-7" />}
              </div>
            </div>
          </div>
        )}
        <div className="-mt-1 flex min-h-7 w-full items-center text-xs">
          <div className="ml-auto flex min-w-0 items-center gap-2">{steps}</div>
        </div>
      </header>
      {error !== undefined && error !== null && (
        <div className="text-destructive">
          {final ? (
            <p role="alert" className="text-sm">
              {errorMessage(error)}
            </p>
          ) : (
            <LoadProblem text={tr('loading.ticketFailed')} onRetry={() => void retry()} />
          )}
        </div>
      )}
      {stuck && <LoadProblem slow className="text-muted-foreground" onRetry={() => void retry()} />}
      {(slow || (!error && !waiting)) && (
        <TicketSkeleton layout={layout ?? project?.layout ?? defaultLayout()} loading={waiting} />
      )}
    </div>
  )
})
