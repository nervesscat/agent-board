import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  CatchBoundary,
  Link,
  type LinkProps,
  useParams,
  useRouter,
  useRouterState,
  useSearch,
} from '@tanstack/react-router'
import { ArrowLeft, ChevronRight } from 'lucide-react'
import { type ReactNode, useRef, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { RowProjectName } from '#/components/Scope'
import { Tip } from '#/components/ui/tooltip'
import { type TicketFull, isMissing } from '#/lib/api'
import { isCombined } from '#/lib/combined'
import { boardLabel } from '#/lib/kindWords'
import { validateLaneSearch } from '#/lib/lanes'
import { moduleOf } from '#/lib/lastModule'
import { layoutLabel } from '#/lib/layout'
import { textOfChoice, useProjectChoice, useProjects } from '#/lib/project'
import { useProjectFrame } from '#/lib/projectFrame'
import { existingScope, parseScope } from '#/lib/scope'
import { useScopeView } from '#/lib/scopeView'
import { useShownSection } from '#/lib/shownSection'
import { ticketQuery, useKnownTicket } from '#/lib/ticketQuery'
import { NEW_START, currentTrail, pageOf, subscribeTrail, ticketOf, wayBack } from '#/lib/trail'
import { useHydrated } from '#/lib/useHydrated'
import { cn } from '#/lib/utils'

/** The path of the page drawn, not of the address, which changes before the new page is there. */
const useDrawnPath = () =>
  useRouterState({ select: (s) => s.matches.at(-1)?.pathname ?? s.location.pathname })

/** How long a press waits to hear that the ticket it goes to is still there, on a slow line. */
const LOOK_FIRST_MS = 400

/** A second press this soon after the first is the same one (Enter twice), not one for the next page back. */
const SAME_PRESS_MS = 350

/** How often the page to go back to is looked at again: one deleted meanwhile is not offered. */
const LOOK_AGAIN_MS = 30_000

interface WayBack {
  /** The name of the page it goes to. */
  name: string
  href: string
  /** The page it goes to, as `pageOf` has it. */
  page: string
  go: () => void
}

/**
 * The page a link on it led here from, by its name; null for a page chosen from a menu, and when that page is gone.
 * Going there is a step back through the browser's history, so the page is as it was left.
 */
export function useWayBack(): WayBack | null {
  const { t } = useTranslation()
  const router = useRouter()
  const trail = useSyncExternalStore(subscribeTrail, currentTrail, () => null)
  const client = useQueryClient()
  const drawn = pageOf(useDrawnPath())
  // An address that leads nowhere draws no page of its own: there the move is over once the router is done.
  const settled = useRouterState({
    select: (s) => s.status === 'idle' && s.resolvedLocation?.href === s.location.href,
  })
  // The history moves before the next page is drawn: until it is, what stands beside the page is still that page's.
  const last = useRef<ReturnType<typeof wayBack>>(null)
  const looking = useRef(false)
  const went = useRef(-Infinity)
  const arrived = trail && (settled || pageOf(trail.stops[trail.at]!.pathname) === drawn)
  const way = arrived ? wayBack(trail) : last.current
  last.current = way

  const pathname = way?.stop.pathname ?? ''
  const at = moduleOf(pathname)
  const ticketId = ticketOf(pathname) ?? ''
  const { data: projects } = useProjects()
  const { lead } = useScopeView(at?.project ?? '')
  const { data: ticket, error } = useQuery({
    ...ticketQuery(ticketId),
    enabled: ticketId !== '',
    staleTime: LOOK_AGAIN_MS,
    refetchInterval: LOOK_AGAIN_MS,
  })
  const known = useKnownTicket(at?.project ?? '', ticketId)
  if (!way || (ticketId && isMissing(error))) return null
  // A project that is gone took its pages with it.
  if (at && projects && !existingScope(parseScope(at.project), projects)) return null
  const title = ticket?.title ?? known?.title
  // Not read yet, it may be gone: it is offered once it is known to be there.
  if (ticketId && title === undefined && !error) return null
  const name = ticketId
    ? `#${ticketId} ${title ?? ''}`.trimEnd()
    : at
      ? layoutLabel(at.page, t, lead)
      : { '/': t('backToModule.home'), '/settings': t('shell.settings'), '/agents': t('shell.connectAgent') }[
          pageOf(pathname)
        ]
  if (!name) return null
  const { steps } = way
  const step = () => {
    went.current = performance.now()
    if (steps === 1) router.history.back()
    else router.history.go(-steps)
  }
  /** Deleted a moment ago, it is said here rather than on the page of a ticket that is gone. */
  const lookFirst = async () => {
    if (looking.current) return
    looking.current = true
    const from = currentTrail()
    const gone = await Promise.race([
      client
        .fetchQuery({ ...ticketQuery(ticketId), staleTime: 0, retry: false })
        .then(() => false, isMissing),
      new Promise<boolean>((resolve) => setTimeout(resolve, LOOK_FIRST_MS, false)),
    ])
    looking.current = false
    if (gone) toast.error(t('notFound.ticket'), { description: name })
    // The reader may have gone elsewhere meanwhile.
    else if (currentTrail() === from) step()
  }
  return {
    name,
    href: way.stop.href,
    page: pageOf(pathname),
    go: () => {
      if (performance.now() - went.current < SAME_PRESS_MS) return
      if (ticketId) void lookFirst()
      else step()
    },
  }
}

/** A page above the one shown, or that one itself (no `to`). */
interface Step {
  key: string
  /** A ticket's number, which is never cut off. */
  number?: string
  name: string
  /** The page it is, as `pageOf` has it. */
  page: string
  to?: LinkProps
  after?: ReactNode
}

/** The path to the page shown, for a page inside another one: a ticket, a section of Settings. Nothing on the others. */
function usePath(): Step[] {
  const { t } = useTranslation()
  const drawn = useDrawnPath()
  const { id: projectId = '' } = useParams({ strict: false }) as { id?: string }
  const ticketId = ticketOf(drawn) ?? ''
  const search = useSearch({ strict: false }) as Record<string, unknown>
  const section = useShownSection()
  // Read after mount: the lists may answer before React has hydrated the bar the server sent without them.
  const hydrated = useHydrated()
  // The list is the one of the projects picked, which a ticket opened from it keeps.
  const list = textOfChoice(useProjectChoice()) ?? projectId
  const { lead: read, ready, nameOf } = useScopeView(list)
  const { lead: opened } = useProjectFrame(undefined)
  const { data: projects } = useProjects()
  // What the ticket's own page read, with its lanes' posts or without: the path asks the board nothing.
  const plain = useQuery<TicketFull>({ queryKey: ticketQuery(ticketId).queryKey, queryFn: skipToken })
  const withLanes = useQuery<TicketFull>({
    queryKey: ticketQuery(ticketId, true).queryKey,
    queryFn: skipToken,
  })
  const known = useKnownTicket(projectId, ticketId)

  if (pageOf(drawn) === '/settings' && section)
    return [
      // The same page from its top, so what led to it stays what it goes back to.
      { key: 'page', name: t('shell.settings'), page: '/settings', to: { to: '/settings', search: true } },
      { key: 'section', name: section, page: '' },
    ]
  if (!ticketId) return []
  // No page of a project that is gone is there to go up to.
  if (hydrated && projects && !isCombined(projectId) && !existingScope(parseScope(projectId), projects))
    return []
  const full = withLanes.dataUpdatedAt > plain.dataUpdatedAt ? withLanes.data : plain.data
  const ticket = hydrated ? (full ?? known) : undefined
  const ancestors = (hydrated && (full?.ancestors ?? (known?.parent ? [known.parent] : []))) || []
  return [
    {
      key: 'page',
      name: boardLabel(hydrated && ready ? read : opened, t),
      page: `/projects/${list}/features`,
      to: { to: '/projects/$id/features', params: { id: list }, state: NEW_START },
      // With several projects picked, whose ticket it is.
      after: hydrated && <RowProjectName name={nameOf(Number(projectId))} className="max-w-32 shrink-[2]" />,
    },
    ...ancestors.map((a, i) => ({
      key: String(a.id),
      number: `#${a.id}`,
      name: a.title,
      page: `ticket ${a.id}`,
      to: {
        to: '/projects/$id/features/$ticketId',
        params: { id: projectId, ticketId: String(a.id) },
        // Back to the parent's list of lanes with the filter it had.
        search: i === ancestors.length - 1 ? validateLaneSearch(search) : {},
        state: NEW_START,
      } as LinkProps,
    })),
    { key: ticketId, number: `#${ticketId}`, name: ticket?.title ?? '', page: `ticket ${ticketId}` },
  ]
}

/** Its place in the bar. On a phone it shares the room with the project's name, and the arrow is always there to press. */
const PLACE = 'flex min-w-11 flex-1 items-center text-muted-foreground max-sm:basis-36'

/** A step above the page is not the page: the router would call it the current one too, as its address starts the page's. */
const ABOVE = { exact: true, includeHash: true }

/**
 * The list's name is cut off last, once every other step is down to its number. The bit of width after it takes the
 * part of a pixel it would lose before that.
 */
const FIRST = "min-w-10 shrink after:-ml-1 after:w-0.5 after:shrink-[9999] after:content-['']"

const LINK =
  'rounded-sm hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset'

/** One line, as tall under a finger as a control of a phone is, with its name cut off where the bar ends. */
const ONE_STEP = cn(
  LINK,
  'flex h-7 min-w-0 items-center gap-1 px-1 max-sm:relative max-sm:before:absolute max-sm:before:inset-x-0 max-sm:before:-inset-y-2',
)

function BackLink({ way, named, className }: { way: WayBack; named: string; className?: string }) {
  const { t } = useTranslation()
  const label = t('backToModule.back', { label: way.name })
  return (
    <Tip content={label}>
      <a
        href={way.href}
        aria-label={label}
        onClick={(e) => {
          // A new tab or window opens the address itself.
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
          e.preventDefault()
          // The second press of a double click would go one page further.
          if (e.detail < 2) way.go()
        }}
        className={cn(ONE_STEP, className)}
      >
        <ArrowLeft className="size-4 shrink-0" />
        <span className={cn('truncate', named)}>{way.name}</span>
      </a>
    </Tip>
  )
}

/**
 * Where the page is, in the top bar: the pages it is inside of, and the way back to the one a link led here from. A
 * main page chosen from the menu has neither, and the bar is then as it always was.
 *
 * It takes the room the bar has left and never more. Too little for a path (a phone) and it is one step: back to the
 * page the reader came from, or else up to the page above.
 */
export function Breadcrumbs() {
  const at = useDrawnPath()
  return (
    // It reads what the pages read: an answer that breaks one of them leaves the bar around it standing.
    <CatchBoundary getResetKey={() => at} errorComponent={() => null}>
      <PathAndWayBack />
    </CatchBoundary>
  )
}

function PathAndWayBack() {
  const { t } = useTranslation()
  const path = usePath()
  const way = useWayBack()
  const above = path.at(-2)
  // Between the list and the page right above: many of them, or a few in little room, are one step ("…").
  const middle = path.slice(1, -2)
  const folds = middle.length > 2
  const nearest = middle.at(-1)
  if (!above) {
    return (
      way && (
        <div data-bar-path="" className={PLACE}>
          <BackLink way={way} named="" />
        </div>
      )
    )
  }
  return (
    <div data-bar-path="" className={cn(PLACE, '@container')}>
      {way && (
        <>
          <BackLink
            way={way}
            className="max-w-24 shrink-0 @max-xs:max-w-none @max-xs:shrink @md:max-w-36 @xl:max-w-56"
            // The path names it already, or a long one has no room for a second name beside it: the arrow alone.
            named={path.some((s) => s.page === way.page) ? '@xs:hidden' : nearest ? '@xs:@max-md:hidden' : ''}
          />
          <span aria-hidden className="mx-2 h-4 shrink-0 border-l @max-xs:hidden" />
        </>
      )}
      <nav aria-label={t('ticketPage.breadcrumb')} className={cn('min-w-0 flex-1', way && '@max-xs:hidden')}>
        {!way && (
          <Tip content={named(above)}>
            <Link
              {...above.to}
              activeOptions={ABOVE}
              aria-label={t('backToModule.back', { label: named(above) })}
              className={cn(ONE_STEP, '@xs:hidden')}
            >
              <ArrowLeft className="size-4 shrink-0" />
              <span className="truncate">{named(above)}</span>
            </Link>
          </Tip>
        )}
        <ol className="flex min-w-0 items-center gap-1 whitespace-nowrap @max-xs:hidden">
          {path.flatMap((step, i) => [
            nearest && i === path.length - 2 && (
              <li key="fold" className={cn('flex shrink-0 items-center gap-1', !folds && '@2xl:hidden')}>
                <ChevronRight aria-hidden className="size-3.5 shrink-0" />
                <Tip content={named(nearest)}>
                  <Link {...nearest.to} activeOptions={ABOVE} aria-label={named(nearest)} className={LINK}>
                    …
                  </Link>
                </Tip>
              </li>
            ),
            <li
              key={step.key}
              // What gives way first is a ticket's title, and the one shown last: a number is never cut.
              style={step.number ? { minWidth: `calc(${step.number.length}ch + 1.5rem)` } : undefined}
              className={cn(
                'flex items-center gap-1',
                i === 0 ? FIRST : i === path.length - 1 ? 'shrink-[500]' : 'shrink-[1000]',
                middle.includes(step) && (folds ? 'hidden' : '@max-2xl:hidden'),
              )}
            >
              {i > 0 && <ChevronRight aria-hidden className="size-3.5 shrink-0" />}
              <Tip content={named(step)}>
                {step.to ? (
                  <Link {...step.to} activeOptions={ABOVE} className={cn(LINK, 'flex min-w-0 gap-1')}>
                    <StepName step={step} />
                  </Link>
                ) : (
                  <span aria-current="page" className="flex min-w-0 gap-1 text-foreground">
                    <StepName step={step} />
                  </span>
                )}
              </Tip>
              {step.after}
            </li>,
          ])}
        </ol>
      </nav>
    </div>
  )
}

const named = (step: Step) => [step.number, step.name].filter(Boolean).join(' ')

function StepName({ step }: { step: Step }) {
  return (
    <>
      {step.number && <span className="shrink-0 tabular-nums">{`${step.number} `}</span>}
      <span className="truncate">{step.name}</span>
    </>
  )
}
