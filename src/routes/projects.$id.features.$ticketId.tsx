import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  type HistoryState,
  Link,
  createFileRoute,
  useLocation,
  useNavigate,
  useRouter,
} from '@tanstack/react-router'
import {
  Archive,
  ArchiveRestore,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ExternalLink,
  Flag,
  FlagOff,
  GitBranch,
  Hand,
  History,
  Layers,
  ListPlus,
  Lock,
  MessageSquare,
  Paperclip,
  Pencil,
  Plus,
  RefreshCw,
  Scale,
  ScrollText,
  X,
} from 'lucide-react'
import {
  type CSSProperties,
  Fragment,
  type ReactNode,
  type Ref,
  type RefObject,
  createContext,
  memo,
  startTransition,
  useCallback,
  useContext,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import type { TFunction } from 'i18next'
import { toast } from 'sonner'
import { Trans, useTranslation } from 'react-i18next'

import { Actor, useActorKinds } from '#/components/Actor'
import { AnnotateImage, useAnnotations } from '#/components/AnnotateImage'
import { ComplexitySelect } from '#/components/Complexity'
import { WorkflowSelect, useWorkflowChoices } from '#/components/WorkflowSelect'
import { RichEditor } from '#/components/RichEditor'
import { AssigneeSelect } from '#/components/AssigneeSelect'
import { BranchSelect } from '#/components/BranchSelect'
import { StatusSelect } from '#/components/StatusSelect'
import { SendBackDialog } from '#/components/SendBackDialog'
import { Attachments } from '#/components/Attachments'
import { Empty } from '#/components/Empty'
import { Markdown } from '#/components/Markdown'
import { NeedsField, NeedsStatus, toastRefusal } from '#/components/Needs'
import { NewTicket } from '#/components/NewTicket'
import { hasGitSide } from '#/lib/kinds'
import { cn } from '#/lib/utils'
import { PendingFiles, useFileDrop } from '#/components/PendingFiles'
import { ResumeCard, useTicketResume } from '#/components/ResumeCard'
import { RunsCard, useTicketRuns } from '#/components/RunsCard'
import { DelayedLoading, SkeletonCard, SkeletonText } from '#/components/Loading'
import { Leaving, isLongList, keepHeight, rowHeight, useGrowing, useParts } from '#/components/GrowingList'
import { TicketArriving } from '#/components/TicketArriving'
import { isOtherTicket } from '#/lib/delayedFlag'
import { PrState } from '#/components/PrState'
import { type FeedTab, FEED_TABS, type SendBackReason } from '#/lib/constants'
import { carryEntryChoices, historyKey, useEntryChoice, useEntryFlag } from '#/lib/remembered'
import { leftAfterSending } from '#/lib/sentDraft'
import { PushBadge, PushDot, RefreshPush } from '#/components/PushDot'
import { Tag, compareTags } from '#/components/Tag'
import { TicketLine } from '#/components/TicketLine'
import { TrashIcon } from '#/components/TrashIcon'
import { TagsInput, useTagChoices } from '#/components/TagsInput'
import { ReachBadge } from '#/components/ReachBadge'
import { ReviewResultButton } from '#/components/ReviewResult'
import { ActionButton, EditBox, Edited, PostActions } from '#/components/PostTools'
import { Thread } from '#/components/Thread'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '#/components/ui/alert-dialog'
import { Badge } from '#/components/ui/badge'
import { Button } from '#/components/ui/button'
import { Checkbox } from '#/components/ui/checkbox'
import { Switch } from '#/components/ui/switch'
import { Tabs, TabsList, TabsTrigger } from '#/components/ui/tabs'
import { Input } from '#/components/ui/input'
import { Label } from '#/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#/components/ui/select'
import { Tip } from '#/components/ui/tooltip'
import { autoPhaseOf } from '#/lib/autoPhases'
import { WorkTimelineCard } from '#/components/WorkTimelineCard'
import { StageHistoryCard } from '#/components/StageHistoryCard'
import {
  del,
  errorMessage,
  get,
  patch,
  post,
  put,
  uploadAll,
  type TicketFull,
  type TicketGit,
  type SummaryHistory,
  type TicketRow,
  type UpdateRow,
} from '#/lib/api'
import { ago, agoLong, clock, dateText, shortSha, stamp } from '#/lib/format'
import {
  laneStageOrder,
  type LaneFilter,
  type LaneSearch,
  NO_FILTER,
  effectiveFilter,
  isFiltering,
  laneFilter,
  laneNeighbours,
  laneSearch,
  sortLanes,
  stageOk,
  tagOk,
  validateLaneSearch,
} from '#/lib/lanes'
import { type AreaId, type Layout, defaultLayout, layoutLabel, shownIn } from '#/lib/layout'
import { useFlip, useStagger } from '#/lib/motion'
import { boardLabel, boardSentence, leadKindOf } from '#/lib/kindWords'
import { RowProjectName } from '#/components/Scope'
import { projectQuery, textOfChoice, useProject, useProjectChoice, useStages } from '#/lib/project'
import { isCombined } from '#/lib/combined'
import { useScopeView } from '#/lib/scopeView'
import {
  type Anchor,
  anchorId,
  cameBack,
  leftBefore,
  parseAnchor,
  useNoteReturn,
  useReveal,
} from '#/lib/reveal'
import { addTags, overTagLimits } from '#/lib/tags'
import { Shown } from '#/lib/shown'
import { type StepList, columnNeighbours, isClosed, isSendBackMove, stageBadge, stageOf } from '#/lib/stages'
import { scrolledAway } from '#/lib/scrolledAway'
import { ticketQuery, useKnownTicket } from '#/lib/ticketQuery'
import { ticketsKey, ticketsQuery } from '#/lib/tickets'
import { useNow } from '#/lib/useNow'

export const Route = createFileRoute('/projects/$id/features/$ticketId')({
  component: TicketPage,
  validateSearch: validateLaneSearch,
  // The ticket is asked for as its link is pressed (or rested on), not once the page's code is here. In the
  // browser only, and not waited for: the page shows what is known of it meanwhile.
  loader: ({ context: { queryClient }, params }) => {
    if (typeof window === 'undefined') return
    void queryClient.prefetchQuery(ticketQuery(params.ticketId))
    // Opened from a page of several projects, its own is not here yet: the ticket is laid out by it.
    const project = projectQuery(params.id)
    if (!isCombined(params.id) && !queryClient.getQueryData(project.queryKey))
      void queryClient.prefetchQuery(project)
  },
  pendingComponent: function Arriving() {
    const { id, ticketId } = Route.useParams()
    return <TicketArriving projectId={id} ticketId={ticketId} codeless />
  },
  // Only while the page's code is on its way: moving between tickets does not wait for anything, and showing
  // this first would take the whole page down twice.
  pendingMs: 50,
  pendingMinMs: 0,
})

/**
 * The window's scroll on each ticket the reader left, by ticket id. Stepping or following a link back to
 * a ticket lands where it was, as Back does (the router keeps that place for Back itself).
 */
const leftAt = new Map<string, number>()

/** How long after the next ticket is drawn a long one before it is taken down. */
const TAKE_DOWN_MS = 100

/** What the address says: the ticket it names (`project/ticket`, '' for none), its #anchor and its filter. */
interface Place {
  page: string
  hash: string
  search: LaneSearch
}
const placeOf = (l: { pathname: string; hash: string; search: unknown }): Place => {
  const named = /\/projects\/([^/]+)\/features\/([^/]+)$/.exec(l.pathname)
  return {
    page: named ? `${named[1]}/${named[2]}` : '',
    hash: l.hash,
    search: validateLaneSearch(l.search as Record<string, unknown>),
  }
}

/**
 * The page answers the press that opens a ticket before it draws it: what is known of the ticket shows at once,
 * the ticket before it is put away, and its own page follows in a second step that a press can interrupt. A
 * ticket of hundreds of posts takes a moment to put up and as long to take down, so a long one put away is
 * taken down in steps of its own, once the next one is there.
 *
 * The address is read here, for the whole page, and as it changes at the press: whatever reads it is drawn
 * again before anything else is, and a ticket of many cards that did would keep its own answer waiting.
 */
function TicketPage() {
  const params = Route.useParams()
  const now = useLocation({ select: placeOf, structuralSharing: true })
  // On the way to another page the ticket stays until that one is there.
  const asked = now.page || `${params.id}/${params.ticketId}`
  const [id = '', ticketId = ''] = asked.split('/')
  // The list a ticket goes back to: that of the projects picked, which it keeps. Handed on as a ref: the choice
  // reads the whole address, and a ticket drawn again for it would keep the press waiting.
  const listId = useRef(id)
  const list = textOfChoice(useProjectChoice()) ?? id
  useEffect(() => {
    listId.current = list
  }, [list])
  const drawn = useDeferredValue(asked, '')
  const [left, setLeft] = useState(drawn)
  const leaving = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (left === drawn) return
    let timer: ReturnType<typeof setTimeout>
    const takeDown = () => {
      // Its feed goes first, a few posts at a time (useGrowing).
      if (leaving.current?.querySelector('[data-row]')) timer = setTimeout(takeDown, 50)
      else startTransition(() => setLeft(drawn))
    }
    timer = setTimeout(takeDown, TAKE_DOWN_MS)
    return () => clearTimeout(timer)
  }, [left, drawn])
  // Whether the lanes' posts are in the feed stays as it was set while stepping from ticket to ticket.
  const [laneFeed, setLaneFeed] = useState(false)
  const client = useQueryClient()
  const long = isLongList(
    client.getQueryData<TicketFull>(ticketQuery(left.split('/')[1] ?? '', laneFeed).queryKey)?.updates
      .length ?? 0,
  )
  const pages = [...new Set(long ? [drawn, left] : [drawn])].filter(Boolean)
  useNoteReturn()
  return (
    <>
      {/* One gone back to before it was taken down is still here. */}
      {!pages.includes(asked) && (
        <TicketArriving
          projectId={id}
          ticketId={ticketId}
          laneFeed={laneFeed}
          steps={<ArrivingSteps projectId={id} ticketId={ticketId} search={now.search} />}
        />
      )}
      {/* The one drawn first: an #id both have is the one of the ticket shown. */}
      {pages.map((page) => {
        const [of = '', ticket = ''] = page.split('/')
        return (
          <div
            key={page}
            ref={page === drawn ? undefined : leaving}
            // Kept laid out, so that going back to it shows it at once (styles.css).
            data-put-away={page === asked ? undefined : ''}
            style={{ '--ticket-header': headerReach } as CSSProperties}
            className="flex flex-col gap-6"
          >
            <Shown value={page === asked}>
              <Leaving value={page !== drawn}>
                <TicketAt
                  id={of}
                  ticketId={ticket}
                  now={now.page === page ? now : undefined}
                  laneFeed={laneFeed}
                  setLaneFeed={setLaneFeed}
                  listId={listId}
                />
              </Leaving>
            </Shown>
          </div>
        )
      })}
    </>
  )
}

interface ViewProps {
  id: string
  ticketId: string
  laneFeed: boolean
  setLaneFeed: (v: boolean) => void
  listId: RefObject<string>
}

/** A ticket with what the address says of it (`now`); one the address has left keeps what it last said. */
function TicketAt({ now, ...view }: ViewProps & { now: Place | undefined }) {
  const [place, setPlace] = useState(now)
  if (now && now !== place) setPlace(now)
  const { hash = '', search } = now ?? place ?? {}
  return <TicketView {...view} hash={hash} search={search ?? NO_SEARCH} />
}
const NO_SEARCH: LaneSearch = {}

const TicketView = memo(function TicketView({
  id,
  ticketId,
  laneFeed,
  setLaneFeed,
  listId,
  hash,
  search,
}: ViewProps & { hash: string; search: LaneSearch }) {
  const filter = laneFilter(search)
  const qc = useQueryClient()
  const navigate = useNavigate()
  const { t: tr } = useTranslation()
  const stages = useStages(id)
  // Which sections show, in which column and order: the project's layout, taken once per ticket shown.
  // Until it loads no section is drawn, rather than drawn in its default place and moved (a #link would
  // land on where it was). A layout saved while the ticket is open applies on the next one shown or the
  // next visit: a section that changed column would be drawn afresh, losing what is typed in it.
  const project = useProject(id)
  // A project with no software kind has no git side: no branch, workspace, repository or run panels.
  const gitSide = hasGitSide(project.data?.kinds)
  const lead = leadKindOf(project.data?.kinds, project.data?.principalKind)
  const live = project.data?.layout ?? (project.isError ? defaultLayout() : undefined)
  const [kept, setKept] = useState<{ ticketId: string; layout: Layout } | null>(null)
  const layout = kept?.ticketId === ticketId ? kept.layout : live
  if (layout && kept?.ticketId !== ticketId) setKept({ ticketId, layout })
  const setFilter = async (f: LaneFilter) => {
    const before = historyKey()
    await navigate({
      to: '/projects/$id/features/$ticketId',
      params: { id, ticketId },
      search: laneSearch(f),
      replace: true,
      // A filter change is the same page: stay where the reader is, and keep the list it steps through.
      resetScroll: false,
      state: true,
    })
    // The same page on a new entry: the activity tab and the open sections it keeps come along.
    carryEntryChoices(before)
  }
  // laneFeed: the lanes' updates folded into this ticket's feed.
  const {
    data: t,
    error,
    dataUpdatedAt: readAt,
  } = useQuery({
    ...ticketQuery(ticketId, laneFeed),
    placeholderData: keepPreviousData,
    refetchInterval: 10_000,
  })
  // A link under another project (its repo moved, its tickets with it): the page goes on to the ticket's own project,
  // so its stages, layout and menu are that project's, as they are for a ticket opened from its own list. While a
  // ticket loads, t may still be the one before (keepPreviousData): only the ticket in the address counts, and the
  // address keeps its search and its #anchor.
  useEffect(() => {
    // Only while it is the page in the address: this one may be on its way out (TicketPage).
    if (!window.location.pathname.endsWith(`/projects/${id}/features/${ticketId}`)) return
    if (t && t.id === Number(ticketId) && String(t.projectId) !== id)
      navigate({
        to: '/projects/$id/features/$ticketId',
        params: { id: String(t.projectId), ticketId },
        search: true,
        hash: true,
        replace: true,
      })
  }, [t, id, ticketId, navigate])
  const { data: ticketGit, error: ticketGitError } = useQuery({
    queryKey: ['ticket-git', ticketId],
    queryFn: () => get<TicketGit>(`/api/tickets/${ticketId}/git`),
    refetchInterval: 30_000,
  })
  // The same function while the page is: the feed's posts are drawn again only when they change.
  const invalidate = useCallback(() => {
    qc.invalidateQueries({ queryKey: ['ticket', ticketId] })
    qc.invalidateQueries({ queryKey: ticketsKey(id) })
    qc.invalidateQueries({ queryKey: ['ticket-git', ticketId] })
    // Its repos, and with them its runs, may have changed.
    qc.invalidateQueries({ queryKey: ['ticket-runs'] })
    // An answer or a move may have started a resume: the Resume card shows it now, not on its next poll.
    qc.invalidateQueries({ queryKey: ['ticket-resume'] })
    // The tags the project's tickets carry, offered under every tags field.
    qc.invalidateQueries({ queryKey: ['project', id] })
  }, [qc, id, ticketId])
  const onError = (err: unknown) => toast.error(errorMessage(err))
  // The ticket a save is for travels in its variables: a save made later (the refusal's "Mark done
  // anyway", a field's delayed save) must not follow the address to the next ticket.
  const update = useMutation({
    mutationFn: ({ ticketId: target, ...p }: Record<string, unknown> & { ticketId: string }) =>
      patch(`/api/tickets/${target}`, p),
    onSuccess: invalidate,
    // A move to done refused for a need not merged yet comes with the human's way past it.
    onError: (err, v) => toastRefusal(err, () => update.mutate({ ...v, force: true })),
  })
  // A move from review back to work asks why before it is saved: one click, kept with the send-back.
  const [sendBackTo, setSendBackTo] = useState<string | null>(null)
  const [sendBackError, setSendBackError] = useState<string | null>(null)
  // The question is about the ticket it was asked on: another ticket shown (Back, or the step to the next) closes it.
  useEffect(() => {
    setSendBackTo(null)
    setSendBackError(null)
  }, [ticketId])
  const sendBackMove = useMutation({
    mutationFn: (v: { status: string; sendBackReason: SendBackReason }) =>
      patch(`/api/tickets/${ticketId}`, v),
    onSuccess: () => {
      setSendBackTo(null)
      setSendBackError(null)
      invalidate()
    },
    // The dialog stays open with the error, so a refused move can be retried or cancelled.
    onError: (err) => setSendBackError(errorMessage(err)),
  })
  const remove = useMutation({
    mutationFn: (keepLanes: boolean) => del(`/api/tickets/${ticketId}${keepLanes ? '?keepLanes=1' : ''}`),
    onSuccess: () => {
      invalidate()
      const parent = t?.ancestors.at(-1)
      if (parent)
        navigate({ to: '/projects/$id/features/$ticketId', params: { id, ticketId: String(parent.id) } })
      else navigate({ to: '/projects/$id/features', params: { id: listId.current } })
    },
    onError,
  })
  // The archive is the human's: a finished top-level ticket comes off the board, its lanes with it.
  const archive = useMutation({
    mutationFn: (to: 'archive' | 'restore') => post(`/api/tickets/${ticketId}/${to}`),
    onSuccess: (_d, to) => {
      invalidate()
      toast.success(to === 'archive' ? tr('ticketPage.archivedToast') : tr('ticketPage.restoredToast'))
    },
    onError,
  })
  // On a lane: the parent's lanes, for previous / next under the same filter. Same query as the
  // parent's own page, so it is usually cached already.
  const { data: parent } = useQuery({
    ...ticketQuery(t?.parentId ?? 0),
    enabled: Boolean(t?.parentId),
    refetchInterval: 10_000,
  })
  // On a top-level ticket: the board's tickets, for previous / next in the same column. Same query
  // as the board, so it is usually cached already.
  const { data: board, dataUpdatedAt: boardReadAt } = useQuery({
    ...ticketsQuery(id, 'root'),
    enabled: Boolean(t) && !t?.parentId,
    refetchInterval: 10_000,
  })
  // The address's #anchor (a post, a reply, the hand-off).
  const anchor = useMemo(() => parseAnchor(hash), [hash])
  // Read just now, it is drawn in a step a press can interrupt, as one already here is (TicketPage).
  const here = useDeferredValue(isOtherTicket(t, ticketId) ? '' : ticketId, '')
  const drawn = here === ticketId && t !== undefined && String(t.id) === ticketId
  // Its cards go up from the top down, the two columns side by side: the first ones at once, the rest in steps.
  const parts = useMemo(() => (layout ? downThePage(layout) : []), [layout])
  const up = useParts(drawn ? parts.length : 0, FIRST_CARDS)
  const isUp = (part: AreaId<'ticket.main'> | AreaId<'ticket.side'>) => parts.indexOf(part) < up
  // First on the page in each of its states, so that how the reader got here is noted before it is drawn.
  const landing = (
    <Landing
      id={id}
      ticketId={ticketId}
      anchor={anchor}
      whole={drawn && layout !== undefined && up === parts.length}
    />
  )
  // Before a move, the window still shows the ticket being left: its scroll is kept for it.
  const router = useRouter()
  useEffect(
    () =>
      router.subscribe('onBeforeNavigate', ({ fromLocation }) => {
        const from = /\/projects\/[^/]+\/features\/([^/]+)$/.exec(fromLocation?.pathname ?? '')
        if (from) leftAt.set(from[1], window.scrollY)
      }),
    [router],
  )
  // A lane's post linked to on this ticket is in the feed with the lanes' posts folded in: folded in
  // once per anchor, so turning it off again stays off.
  const anchoredPost = anchorId(anchor?.holder ?? anchor?.target, 'post')
  const foldedFor = useRef<string | null>(null)
  // The page's own breadcrumbs: the floating header shows them while these are scrolled out of view.
  // A state, not a ref: after the skeleton the page draws a new nav, and the observer must watch that one.
  const [crumbs, setCrumbs] = useState<HTMLElement | null>(null)
  useEffect(() => {
    if (!drawn || !anchor || anchoredPost === null || laneFeed || foldedFor.current === anchor.hash) return
    if (t.lanes.length && !t.updates.some((u) => u.id === anchoredPost)) {
      foldedFor.current = anchor.hash
      setLaneFeed(true)
    }
  }, [drawn, anchor, anchoredPost, laneFeed, t])

  // Stepping to another ticket, the previous one stays on screen until the new one loads: its git state
  // may come first, and must not show under the previous ticket's branch.
  const git = t && t.id === Number(ticketId) ? ticketGit : undefined
  // Here, not only in the Runs card: with none to show the card is left out, and its column with it.
  const runs = useTicketRuns(t, git)
  const resume = useTicketResume(t)

  // The ticket asked for is not here yet: what is known of it is shown, never the previous one's data under its
  // number. A refetch that fails keeps the ticket on screen, with the error above it: the open fields keep
  // their text.
  if (!t || isOtherTicket(t, ticketId) || here !== ticketId)
    return (
      <>
        {landing}
        <TicketArriving
          projectId={id}
          ticketId={ticketId}
          layout={layout}
          laneFeed={laneFeed}
          error={error}
          steps={<ArrivingSteps projectId={id} ticketId={ticketId} search={search} />}
        />
      </>
    )

  // The fields on screen are this ticket's: a save names it (the page can show a previous ticket while the next loads).
  // `opts` is told of the answer to this save, also when another was made meanwhile: mutate's own callbacks run for
  // the last call only.
  const save = (p: Record<string, unknown>, opts?: RepoSaveAnswer) =>
    void update.mutateAsync({ ...p, ticketId: String(t.id) }).then(
      (data) => opts?.onSettled(data, null),
      (err: unknown) => opts?.onSettled(undefined, err),
    )
  const kind = stageOf(stages, t.status).kind
  // null: a section with nothing to show on this ticket. It is left out of its column, so a column
  // with nothing left to show is not drawn and the other one takes the page's width.
  const sections: Record<AreaId<'ticket.main'>, ReactNode> = {
    'ticket.instructions': (
      <div id="instructions" className="scroll-mt-[calc(var(--ticket-header,4rem)+1rem)]">
        <Instructions
          key={t.id}
          t={t}
          onSave={(body) => update.mutateAsync({ body, ticketId: String(t.id) })}
          onChange={invalidate}
        />
      </div>
    ),
    // Keyed by ticket, as the activity is: a phase typed for one ticket does not follow to the next.
    'ticket.tasks': <Tasks key={t.id} t={t} onChange={invalidate} />,
    'ticket.timeline': (
      <div id="timeline" className="scroll-mt-[calc(var(--ticket-header,4rem)+1rem)]">
        <WorkTimelineCard key={t.id} t={t} />
        <StageHistoryCard key={`history-${t.id}`} t={t} onChange={invalidate} />
      </div>
    ),
    'ticket.lanes': (
      <div id="lanes" className="scroll-mt-[calc(var(--ticket-header,4rem)+1rem)]">
        <Lanes key={t.id} t={t} filter={filter} onFilter={setFilter} />
      </div>
    ),
    'ticket.activity': (
      <div id="activity" className="scroll-mt-[calc(var(--ticket-header,4rem)+1rem)]">
        <ShownAnchor value={drawn ? anchor : null}>
          {/* Keyed by ticket: the tab and the draft do not follow to the next one. */}
          <Activity key={t.id} t={t} onChange={invalidate} laneFeed={laneFeed} onLaneFeed={setLaneFeed} />
        </ShownAnchor>
      </div>
    ),
    'ticket.runs':
      gitSide && runs.shown ? (
        <RunsCard t={t} git={git} onChange={invalidate} />
      ) : gitSide && runs.loading ? (
        <DelayedLoading label={tr('loading.runs')}>
          <SkeletonCard className="p-3" lines={2} />
        </DelayedLoading>
      ) : null,
    'ticket.resume': resume.shown ? <ResumeCard t={t} onChange={invalidate} /> : null,
    'ticket.details': <Details key={t.id} t={t} git={gitSide} onSave={(p, opts) => save(p, opts)} />,
    'ticket.branch': gitSide ? <BranchPanel t={t} git={git} gitFailed={Boolean(ticketGitError)} /> : null,
    'ticket.workspaces': gitSide ? (
      <WorkspacesPanel t={t} git={git} gitFailed={Boolean(ticketGitError)} onChange={invalidate} />
    ) : null,
  }
  const main = layout ? shownIn(layout, 'ticket.main').filter((s) => sections[s] != null) : []
  const side = layout ? shownIn(layout, 'ticket.side').filter((s) => sections[s] != null) : []
  // The selector's tabs, in the order the page draws its sections rather than in a list of their own:
  // the summary rides on top of the main column when the ticket has one, and Instructions has no tab
  // (it is the ticket's own text, at the top, not something to jump to).
  const tabs: { key: string; label: string }[] = [
    ...(t.summary ? [{ key: 'summary', label: tr('ticketPage.summary') }] : []),
    ...main.filter(hasTab).map((a) => tabOf(a, tr)),
  ]

  return (
    <>
      {landing}
      <Breadcrumbs ref={setCrumbs} projectId={id} t={t} filter={filter} />
      {error && (
        <p role="alert" className="text-sm break-words text-destructive">
          {errorMessage(error)}
        </p>
      )}
      <SendBackDialog
        open={sendBackTo !== null}
        pending={sendBackMove.isPending}
        error={sendBackError}
        onPick={(reason) => {
          if (!sendBackTo) return
          setSendBackError(null)
          sendBackMove.mutate({ status: sendBackTo, sendBackReason: reason })
        }}
        onCancel={() => {
          if (sendBackMove.isPending) return
          setSendBackTo(null)
          setSendBackError(null)
        }}
      />

      {/* The header stays in view once scrolled up to the top bar (h-12 and its border), with the
            page scrolling under it: opaque, above the feed's positioned bits, below the top bar.
            Its padding keeps the title off the top bar's edge; the margins take it back at rest. */}
      <header
        ref={measureHeader}
        className="sticky top-[calc(3rem+1px+env(safe-area-inset-top))] z-10 -mb-2 -mt-6 flex flex-wrap items-start gap-3 bg-background pb-2 pt-6"
      >
        {/* The page's breadcrumbs, on a line above the title, while the page's own are scrolled away. The
              header's top padding is the page's gap above it (the margin takes it back at rest), so this
              line takes no room of its own: the header's height does not change when it comes and goes. It
              sticks exactly when the page's own go under the top bar. */}
        <FloatingBreadcrumbs page={crumbs} projectId={id} t={t} filter={filter} />
        {/* At least 12rem wide: a toolbar too wide to sit beside it wraps under it, not squeezes the title. */}
        <div className="min-w-48 flex-1">
          <InlineTitle key={t.id} t={t} onSave={(title) => save({ title })} />
          <TicketLine createdBy={t.createdBy} createdAt={t.createdAt} updatedAt={t.updatedAt}>
            <InlineTags key={t.id} t={t} projectId={id} onSave={(tags) => save({ tags })} />
          </TicketLine>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {t.archivedAt && (
            <Tip
              content={tr(t.parentId ? 'ticketPage.archivedByLane' : 'ticketPage.archivedBy', {
                name: t.archivedBy || tr('ticketPage.someone'),
                when: ago(t.archivedAt),
              })}
            >
              <span className="inline-flex items-center gap-1 rounded-md bg-muted px-2 py-1 text-xs text-muted-foreground">
                <Archive className="size-3.5" /> {tr('ticketPage.archivedBadge')}
              </span>
            </Tip>
          )}
          {t.archivedAt && !t.parentId && (
            <Button
              variant="outline"
              size="sm"
              disabled={archive.isPending}
              onClick={() => archive.mutate('restore')}
            >
              <ArchiveRestore /> {tr('ticketBoard.restore')}
            </Button>
          )}
          <NeedsStatus t={t} />
          {t.updates.some((u) => u.decision && !u.decidedAt) && (
            <span className="inline-flex items-center gap-1 rounded-md bg-amber-500/10 px-2 py-1 text-xs text-amber-700 dark:text-amber-400">
              <Scale className="size-3.5" /> {tr('ticketPage.decisionNeeded')}
            </span>
          )}
          <StatusSelect
            stages={stages}
            value={t.status}
            onChange={(status) => {
              if (isSendBackMove(stages, t.status, status)) {
                setSendBackError(null)
                setSendBackTo(status)
              } else save({ status })
            }}
            // At a phone's width a stage name at the character limit is wider than the row: the picker
            // gives way with the rest of the header rather than widening the page.
            className="min-w-0"
          />
          <div className="flex items-center gap-1.5">
            <Label htmlFor="complexity" className="text-xs font-normal text-muted-foreground">
              {tr('newTicket.complexity')}
            </Label>
            <ComplexitySelect
              id="complexity"
              value={t.complexity}
              onChange={(complexity) => save({ complexity })}
            />
          </div>
          {!t.archivedAt && !t.parentId && isClosed(kind) && (
            <Tip content={boardSentence(lead, tr, 'ticketPage.archiveTip', 'kindWords.archiveTip')}>
              <Button
                variant="outline"
                size="sm"
                disabled={archive.isPending}
                onClick={() => archive.mutate('archive')}
              >
                <Archive /> {tr('ticketBoard.archive')}
              </Button>
            </Tip>
          )}
          {/* A PR's ticket cannot be deleted: it is archived instead. */}
          {!t.prId && (
            // Keyed by the ticket: this page is reused when a delete returns to the parent, and the dialog
            // must not carry the lane's open state over to it.
            <TicketQuestion key={t.id}>
              <AlertDialogTrigger render={<Button variant="ghost" size="icon-sm" />}>
                <TrashIcon />
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>{tr('ticketPage.deleteTitle')}</AlertDialogTitle>
                  <AlertDialogDescription>
                    {tr('ticketPage.deleteBody')}
                    {t.lanes.length > 0 && ` ${tr('ticketPage.deleteLanes', { count: t.lanes.length })}`}
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>{tr('ticketBoard.cancel')}</AlertDialogCancel>
                  {t.lanes.length > 0 && (
                    <AlertDialogAction variant="outline" onClick={() => remove.mutate(true)}>
                      {tr('ticketPage.deleteKeepLanes')}
                    </AlertDialogAction>
                  )}
                  <AlertDialogAction onClick={() => remove.mutate(false)}>
                    {t.lanes.length > 0 ? tr('ticketPage.deleteWithLanes') : tr('postTools.delete')}
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </TicketQuestion>
          )}
        </div>
        {/* The section selector and the step controls share this row, riding in the sticky header: the
              page can scroll past the breadcrumb, but its sections and going to the previous or next
              ticket stay one click away. The row keeps its height while the board or the parent ticket
              loads, so the header does not grow under a heading the page has already scrolled to. The
              steps shrink with the row, their label wrapping even inside a long word, and never take it
              past the page's edge, however long the stage's name is and whatever it breaks on. */}
        {(main.length > 0 || !t.prId) && (
          <div className="-mt-1 flex min-h-7 w-full items-center gap-2 text-xs">
            {tabs.length > 0 && <TicketSectionNav key={t.id} items={tabs} />}
            <div className="ml-auto flex min-w-0 items-center gap-2">
              {!t.prId && parent && <LaneNav projectId={id} lanes={parent.lanes} id={t.id} filter={filter} />}
              {!t.prId && !t.parentId && board && (
                <StageNav
                  key={t.id}
                  projectId={id}
                  tickets={board}
                  t={t}
                  pageIsNewer={readAt >= boardReadAt}
                />
              )}
            </div>
          </div>
        )}
      </header>

      {/* One column when the layout leaves the other empty. */}
      <div
        className={cn(
          'grid grid-cols-1 gap-6',
          main.length > 0 && side.length > 0 && 'lg:grid-cols-[minmax(0,1fr)_18rem]',
        )}
      >
        {/* minmax(0,…) and min-w-0: a long line (a lane's last update, a code block) must not
              widen the page */}
        {main.length > 0 && (
          <div data-ticket-column="main" className="min-w-0 space-y-6">
            {t.summary && (
              <div id="summary" className="scroll-mt-[calc(var(--ticket-header,4rem)+1rem)]">
                <ShownAnchor value={drawn ? anchor : null}>
                  <SummaryCard t={t} />
                </ShownAnchor>
              </div>
            )}
            {main.filter(isUp).map((s) => (
              <Fragment key={s}>{sections[s]}</Fragment>
            ))}
            {/* The cards still to come may have files of their own, as posts not drawn yet do (Gallery). */}
            {!main.every(isUp) && <span hidden data-waiting="" />}
          </div>
        )}
        {side.length > 0 && (
          <SideColumn>
            {side.filter(isUp).map((s) => (
              <Fragment key={s}>{sections[s]}</Fragment>
            ))}
          </SideColumn>
        )}
      </div>
    </>
  )
})

/**
 * A question about the ticket around it: it closes when that ticket is put away, so it is never answered over the
 * next one. A part of its own, as Landing is, so that being put away concerns it alone.
 */
function TicketQuestion({ children }: { children: ReactNode }) {
  const shown = useContext(Shown)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!shown) setOpen(false)
  }, [shown])
  return (
    <AlertDialog open={open && shown} onOpenChange={setOpen}>
      {children}
    </AlertDialog>
  )
}

/** The cards drawn with the ticket's header: the first of each column. */
const FIRST_CARDS = 2

/** The cards of both columns in the order they are met down the page. */
function downThePage(layout: Layout) {
  const main = shownIn(layout, 'ticket.main')
  const side = shownIn(layout, 'ticket.side')
  return Array.from({ length: Math.max(main.length, side.length) }, (_, i) => [main[i], side[i]])
    .flat()
    .filter((part) => part !== undefined)
}

/**
 * Where the reader lands on the ticket: its anchor brought into view, or the place it was left at. A part of its
 * own, drawing nothing, so that being put away or shown again concerns it alone and not the cards around it.
 */
function Landing({
  id,
  ticketId,
  anchor,
  whole,
}: {
  id: string
  ticketId: string
  anchor: Anchor | null
  /** The ticket is drawn, to its last card: what is above and under the place is there. */
  whole: boolean
}) {
  const shown = useContext(Shown)
  // Once this ticket is drawn, and shown: another may still be on the page while this one loads. The page is the
  // ticket in its project: a redirect to the ticket's own project is another page, and the anchor is brought into
  // view again on it (the layout of the first one is drawn over the reveal).
  useReveal(anchor, { page: `${id}/${ticketId}`, ready: whole && shown })
  // Arriving at a ticket left before (a step, a link; an anchor is reveal's): the page goes back to where it
  // was, once it is drawn and tall enough. So it does on Back, to the place that entry of the history was left
  // at: the router's own restoring comes before the page is drawn. The reader turning the wheel, touching or
  // typing takes the page back.
  useEffect(() => {
    const at = cameBack() ? leftBefore()?.scrollY : leftAt.get(ticketId)
    if (!shown || !whole || at === undefined || window.location.hash) return
    let frame = 0
    let tries = 0
    const step = () => {
      if (Math.abs(window.scrollY - at) < 1 || tries++ > 90) return
      window.scrollTo(0, at)
      frame = requestAnimationFrame(step)
    }
    const stop = () => {
      cancelAnimationFrame(frame)
      for (const e of ['wheel', 'touchstart', 'keydown', 'mousedown'] as const)
        window.removeEventListener(e, stop)
    }
    for (const e of ['wheel', 'touchstart', 'keydown', 'mousedown'] as const)
      window.addEventListener(e, stop, { passive: true })
    frame = requestAnimationFrame(step)
    return stop
  }, [shown, whole, ticketId])
  return null
}

type CrumbsProps = { projectId: string; t: TicketFull; filter: LaneFilter }

/**
 * The path to the ticket: Ongoing features, the tickets it is a lane of, the ticket. At the top of the page,
 * and again in the floating header (`compact`) while the page's own is scrolled away.
 */
function Breadcrumbs({
  projectId,
  t,
  filter,
  compact = false,
  ref,
}: CrumbsProps & { compact?: boolean; ref?: Ref<HTMLElement> }) {
  const { t: tr } = useTranslation()
  // Back to the list it was opened from: that of the projects picked, which a ticket keeps.
  const list = textOfChoice(useProjectChoice()) ?? projectId
  const { lead, nameOf } = useScopeView(list)
  return (
    <nav
      ref={ref}
      aria-label={tr('ticketPage.breadcrumb')}
      className={cn(
        'flex items-center gap-1 text-muted-foreground',
        // The bar is one line: the path shortens (each ticket's title cut off) instead of wrapping.
        compact ? 'min-w-0 flex-nowrap overflow-hidden text-xs' : 'flex-wrap text-sm',
      )}
    >
      <Link
        to="/projects/$id/features"
        params={{ id: list }}
        className={cn('hover:text-foreground', compact && 'shrink-0')}
      >
        {boardLabel(lead, tr)}
      </Link>
      {/* With several projects picked, whose ticket it is. */}
      <RowProjectName name={nameOf(Number(projectId))} className="shrink-0" />
      {t.ancestors.map((a) => (
        <span key={a.id} className="inline-flex min-w-0 items-center gap-1">
          <ChevronRight className="size-3.5 shrink-0" />
          <Link
            to="/projects/$id/features/$ticketId"
            params={{ id: projectId, ticketId: String(a.id) }}
            // Back to the parent's list with the filter it had.
            search={a.id === t.parentId ? laneSearch(filter) : {}}
            className={cn('truncate hover:text-foreground', compact ? 'max-w-32 sm:max-w-48' : 'max-w-64')}
          >
            #{a.id} {a.title}
          </Link>
        </span>
      ))}
      <ChevronRight className="size-3.5 shrink-0" />
      <span className={cn('shrink-0', !compact && 'text-foreground')}>#{t.id}</span>
    </nav>
  )
}

/**
 * The breadcrumbs of the floating header, there while the page's own (`page`) are scrolled away. It watches that by
 * itself: the scroll that takes them out of view, or the page being put away, draws this line and not the ticket.
 */
function FloatingBreadcrumbs({ page, ...crumbs }: CrumbsProps & { page: HTMLElement | null }) {
  if (!useCrumbsAway(page, true, String(crumbs.t.id))) return null
  return (
    <div className="absolute inset-x-0 top-1 flex min-w-0 items-center">
      <Breadcrumbs {...crumbs} compact />
    </div>
  )
}

/**
 * Whether the page's own breadcrumbs (`page`) are scrolled out of view, up under the top bar: the floating
 * header then shows them, and only then, so they are never on screen twice. The header's stuck offset is the
 * top bar's height, which is where the page's breadcrumbs go out of sight. `drawn`: the page has its
 * breadcrumbs and header. `ticketId`: a new ticket starts out not scrolled away, whatever the last one was.
 */
function useCrumbsAway(crumbs: HTMLElement | null, drawn: boolean, ticketId: string) {
  const [away, setAway] = useState(false)
  const [shownFor, setShownFor] = useState(ticketId)
  if (shownFor !== ticketId) {
    setShownFor(ticketId)
    setAway(false)
  }
  useEffect(() => {
    // The header is read here, not when the hook renders: a detached nav has no header beside it.
    const header = crumbs?.parentElement?.querySelector('header')
    // Not the header of a page just taken down: it has no place to be scrolled away from.
    if (!drawn || !crumbs || !header?.isConnected) return
    let seen: IntersectionObserver | undefined
    const watch = () => {
      seen?.disconnect()
      const bar = parseFloat(getComputedStyle(header).top)
      seen = new IntersectionObserver(([entry]) => setAway(scrolledAway(entry!, bar)), {
        rootMargin: `-${bar}px 0px 0px 0px`,
      })
      seen.observe(crumbs)
    }
    watch()
    // The top bar's height follows the device's safe area, which turns with the screen.
    window.addEventListener('resize', watch)
    return () => {
      window.removeEventListener('resize', watch)
      seen?.disconnect()
    }
  }, [crumbs, drawn, ticketId])
  return away
}

/**
 * The ticket page's side column. Side by side, it stays under the stuck header while the main column scrolls
 * with the page, and scrolls by itself when it is taller than what is left of the window. Its scrollbar is
 * not drawn, so it never stands beside the window's: the edge that has more behind it is blurred and faded
 * instead, with a tiny arrow on it that scrolls a screenful that way. Stacked, it is part of the page's one
 * scroll, with no fade and no arrow. The padding and the negative margin keep the focus rings of its cards
 * inside the box the scroll clips to.
 */
function SideColumn({ children }: { children: ReactNode }) {
  const { t: tr } = useTranslation()
  const column = useRef<HTMLElement>(null)
  const up = useRef<HTMLButtonElement>(null)
  const down = useRef<HTMLButtonElement>(null)
  const [more, setMore] = useState({ above: false, below: false })
  useEffect(() => {
    const el = column.current
    if (!el) return
    const read = () => {
      const above = el.scrollTop > 1
      const below = el.scrollTop + el.clientHeight < el.scrollHeight - 1
      setMore((m) => (m.above === above && m.below === below ? m : { above, below }))
    }
    read()
    el.addEventListener('scroll', read, { passive: true })
    // Its cards grow and shrink, and the window's height changes how much of it shows.
    const resized = new ResizeObserver(read)
    resized.observe(el)
    for (const c of Array.from(el.children)) resized.observe(c)
    const added = new MutationObserver(() => {
      for (const c of Array.from(el.children)) resized.observe(c)
      read()
    })
    added.observe(el, { childList: true })
    return () => {
      el.removeEventListener('scroll', read)
      resized.disconnect()
      added.disconnect()
    }
  }, [])
  // An arrow that goes away under the keyboard (the end was reached) hands the focus to the other one.
  useEffect(() => {
    if (!more.below && document.activeElement === down.current) up.current?.focus()
    if (!more.above && document.activeElement === up.current) down.current?.focus()
  }, [more])
  const go = (direction: 1 | -1) => {
    const el = column.current
    if (!el) return
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    el.scrollBy({ top: direction * el.clientHeight * 0.85, behavior: calm ? 'auto' : 'smooth' })
  }
  return (
    <div className="relative min-w-0 lg:sticky lg:top-[calc(var(--ticket-header,4rem)+1rem)] lg:-m-1 lg:self-start">
      <aside
        ref={column}
        data-ticket-column="side"
        data-more-above={more.above}
        data-more-below={more.below}
        className="min-w-0 space-y-4 lg:max-h-[calc(100dvh-var(--ticket-header,4rem)-1.5rem)] lg:overflow-y-auto lg:p-1 lg:[scrollbar-width:none] lg:[&::-webkit-scrollbar]:hidden"
      >
        {children}
      </aside>
      <SideEdge
        edge="top"
        shown={more.above}
        label={tr('ticketPage.scrollSideUp')}
        onGo={() => go(-1)}
        button={up}
      />
      <SideEdge
        edge="bottom"
        shown={more.below}
        label={tr('ticketPage.scrollSideDown')}
        onGo={() => go(1)}
        button={down}
      />
    </div>
  )
}

/**
 * One edge of the side column that has more behind it: the cards under it are blurred and fade into the
 * page's background, and a tiny arrow sits centred on it. Side by side only; never in the way of the
 * pointer except on the arrow itself.
 */
function SideEdge({
  edge,
  shown,
  label,
  onGo,
  button,
}: {
  edge: 'top' | 'bottom'
  shown: boolean
  label: string
  onGo: () => void
  button: RefObject<HTMLButtonElement | null>
}) {
  const top = edge === 'top'
  const Arrow = top ? ChevronUp : ChevronDown
  return (
    <div
      data-side-edge={edge}
      aria-hidden={!shown}
      className={cn(
        'pointer-events-none absolute inset-x-0 hidden h-11 transition-opacity motion-reduce:transition-none lg:block',
        top ? 'top-0' : 'bottom-0',
        shown ? 'opacity-100' : 'invisible opacity-0',
      )}
    >
      <div
        className={cn(
          'absolute inset-0 bg-linear-to-b backdrop-blur-[3px]',
          top
            ? 'from-background via-background/70 to-transparent [mask-image:linear-gradient(to_bottom,#000_30%,transparent)]'
            : 'from-transparent via-background/70 to-background [mask-image:linear-gradient(to_top,#000_30%,transparent)]',
        )}
      />
      <Tip content={label}>
        <button
          ref={button}
          type="button"
          tabIndex={shown ? 0 : -1}
          aria-label={label}
          onClick={onGo}
          className={cn(
            'pointer-events-auto absolute left-1/2 flex size-5 -translate-x-1/2 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
            top ? 'top-0.5' : 'bottom-0.5',
          )}
        >
          <Arrow className="size-3.5" aria-hidden />
        </button>
      </Tip>
    </div>
  )
}

/** The anchor of the URL to the feed's posts, once the ticket it is on is the one shown. */
const ShownAnchor = createContext<Anchor | null>(null)

/**
 * How far down the stuck header reaches (the top bar and itself), as --ticket-header on the page: what
 * the page scrolls to (an anchor such as #tasks) stops below it rather than behind it. Not the page's
 * scroll padding,
 * which would count the header's own fields as hidden behind it and scroll away when they take focus.
 */
/** The last one measured, which the next page starts with: setting another restyles everything on the page. */
let headerReach: string | undefined

function measureHeader(header: HTMLElement | null) {
  const page = header?.parentElement
  if (!header || !page) return
  const measure = () => {
    const top = parseFloat(getComputedStyle(header).top)
    // The rectangle's height, not offsetHeight: a row with a fractional height must count in full, or
    // a heading scrolled to just below the header peeks under its last pixel.
    headerReach = `${top + header.getBoundingClientRect().height}px`
    if (page.style.getPropertyValue('--ticket-header') !== headerReach)
      page.style.setProperty('--ticket-header', headerReach)
  }
  measure()
  const resized = new ResizeObserver(measure)
  resized.observe(header)
  return () => resized.disconnect()
}

/** The title, renamed where it is: click it, Enter or leaving the field saves, Esc cancels. */
function InlineTitle({ t, onSave }: { t: TicketFull; onSave: (title: string) => void }) {
  const { t: tr } = useTranslation()
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState(t.title)
  // The title the field was opened with: a title an agent changed meanwhile is not an edit of this field.
  const [opened, setOpened] = useState(t.title)
  const titleRef = useRef<HTMLSpanElement>(null)
  // Enter or Escape closes the field from the keyboard: the focus goes back to the title, not the page.
  const returnFocus = useRef(false)
  // A Space pressed on the title, so that its keyup opens the field.
  const spaceDown = useRef(false)
  useEffect(() => {
    if (!editing && returnFocus.current) {
      returnFocus.current = false
      titleRef.current?.focus()
    }
  }, [editing])
  const open = () => {
    setOpened(t.title)
    setValue(t.title)
    setEditing(true)
  }
  const done = (save: boolean) => {
    setEditing(false)
    const title = value.trim()
    if (save && title && value !== opened) onSave(title)
  }
  if (editing)
    return (
      <Input
        aria-label={tr('ticketPage.title')}
        autoFocus
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => done(true)}
        onKeyDown={(e) => {
          // The keys of an IME composition are the input method's: its Enter confirms a word, it does not save.
          if (e.nativeEvent.isComposing || e.keyCode === 229) return
          // A held Enter that opened the field must not close it again through its repeats.
          if (e.key === 'Enter' && e.repeat) return
          if (e.key === 'Enter' || e.key === 'Escape') returnFocus.current = true
          if (e.key === 'Enter') done(true)
          if (e.key === 'Escape') done(false)
        }}
        className="h-9 text-lg font-semibold"
      />
    )
  return (
    <h1 className="text-xl font-semibold tracking-tight">
      <span className="text-muted-foreground">#{t.id}</span>{' '}
      {/* A span with the button's role, not a button: browsers draw a button as an inline-block, which drops a
            title too wide for the line under the #id, while a span wraps its text in the heading's own flow.
            Like a button, Space opens the field on its keyup, so a held Space does not type into it. */}
      <Tip content={tr('ticketPage.clickToRename')}>
        <span
          ref={titleRef}
          role="button"
          tabIndex={0}
          onClick={open}
          onKeyDown={(e) => {
            if (e.key === ' ') {
              e.preventDefault()
              spaceDown.current = true
            }
            if (e.key === 'Enter' && !e.repeat) {
              e.preventDefault()
              open()
            }
          }}
          onKeyUp={(e) => {
            // Only a Space that went down on the title opens the field, as a button's does.
            if (e.key !== ' ' || !spaceDown.current) return
            spaceDown.current = false
            open()
          }}
          // A Space held across a Tab must not leave its press behind for the next keyup on the title.
          onBlur={() => {
            spaceDown.current = false
          }}
          className="inline cursor-text text-left decoration-muted-foreground/50 decoration-dotted underline-offset-4 hover:underline"
        >
          {t.title}
        </span>
      </Tip>
    </h1>
  )
}

/**
 * The tags, edited where they are as chips (`TagsInput`), with the project's suggestions and used tags
 * offered under them. Enter on an empty text or leaving the field and its chips saves, Esc cancels.
 */
function InlineTags({
  t,
  projectId,
  onSave,
}: {
  t: TicketFull
  projectId: string
  onSave: (tags: string[]) => void
}) {
  const { t: tr } = useTranslation()
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState<string[]>([])
  const [text, setText] = useState('')
  // The tags the field was opened with: tags an agent changed meanwhile are not an edit of this field.
  const [opened, setOpened] = useState(t.tags)
  const choices = useTagChoices(projectId, value)
  const focusText = useCallback((el: HTMLDivElement | null) => el?.querySelector('input')?.focus(), [])
  const done = (save: boolean) => {
    setEditing(false)
    const tags = addTags(value, text)
    const over = overTagLimits(tags)
    // Tags the server would refuse are not sent: the ticket keeps the ones it has.
    if (save && !over.tooMany && !over.tooLong && tags.join('\n') !== opened.join('\n')) onSave(tags)
  }
  if (editing)
    return (
      <div
        className="w-full max-w-sm min-w-0 space-y-1"
        ref={focusText}
        onBlur={(e) => {
          // Leaving for another window keeps the edit; leaving the field and its chips ends it.
          if (!document.hasFocus() || e.currentTarget.contains(e.relatedTarget as Node | null)) return
          done(true)
        }}
        onKeyDown={(e) => {
          if (e.defaultPrevented || e.nativeEvent.isComposing) return
          // Enter in the text saves; Enter on a suggested chip is the chip's own, and adds its tag.
          if (e.key === 'Enter' && e.target instanceof HTMLInputElement && !text.trim()) {
            e.preventDefault()
            done(true)
          }
          if (e.key === 'Escape') done(false)
        }}
      >
        <TagsInput
          aria-label={tr('ticketPage.tagsAria')}
          value={value}
          onChange={setValue}
          text={text}
          onTextChange={setText}
          placeholder={tr('ticketPage.tagsPlaceholder')}
          choices={choices}
          className="min-h-6 text-xs md:text-xs"
        />
      </div>
    )
  const open = () => {
    setOpened(t.tags)
    setValue(t.tags)
    setText('')
    setEditing(true)
  }
  return t.tags.length > 0 ? (
    <Tip content={tr('ticketPage.editTagsTip')}>
      <button type="button" onClick={open} className="inline-flex flex-wrap gap-1">
        {[...t.tags].sort(compareTags).map((tag) => (
          <Tag key={tag} tag={tag} />
        ))}
      </button>
    </Tip>
  ) : (
    <button type="button" onClick={open} className="hover:text-foreground">
      {tr('ticketPage.addTags')}
    </button>
  )
}

/**
 * The instructions, edited where they are with the rich text editor (click the text, or "edit"), and
 * the files that go with them: attach (in the editor's toolbar while editing), paste or drop to add, ×
 * to remove. Files are kept as soon as they are added; the text when saved.
 */
function Instructions({
  t,
  onSave,
  onChange,
}: {
  t: TicketFull
  onSave: (body: string) => Promise<unknown>
  onChange: () => void
}) {
  const { t: tr } = useTranslation()
  const [editing, setEditing] = useState(false)
  const [expanded, setExpanded] = useState(false)
  // A save on its way: the editor is locked until the board answers.
  const [saving, setSaving] = useState(false)
  const [body, setBody] = useState(t.body)
  // The text the editor was opened with: a text an agent changed meanwhile is not an edit of this editor.
  const [opened, setOpened] = useState(t.body)
  // An editor nothing was typed in yet goes on with that text: an edit does not start from the old one.
  if (editing && body === opened && opened !== t.body) {
    setOpened(t.body)
    setBody(t.body)
  }
  // The batches on their way, queued or in flight: the attach button reads "attaching…" until the
  // last one has landed.
  const [attaching, setAttaching] = useState(0)
  const fileInput = useRef<HTMLInputElement>(null)
  // One batch after another. A picture and the files picked after it are accepted as separate
  // batches in the same task, so two uploads would otherwise run at once and the board would number
  // them in whichever order they finished rather than the order they were picked. A batch that fails
  // is toasted and the queue moves on.
  const sending = useRef<Promise<unknown>>(Promise.resolve())
  const onError = (err: unknown) => toast.error(errorMessage(err))
  const accept = (files: File[]) => {
    if (!files.length) return
    setAttaching((n) => n + 1)
    sending.current = sending.current.then(async () => {
      try {
        const attachmentIds = await uploadAll(files)
        await post(`/api/tickets/${t.id}/attachments`, { attachmentIds })
        onChange()
      } catch (err) {
        onError(err)
      } finally {
        setAttaching((n) => n - 1)
      }
    })
  }
  const detach = useMutation({
    mutationFn: (attachmentId: number) => del(`/api/tickets/${t.id}/attachments/${attachmentId}`),
    onSuccess: onChange,
    onError,
  })
  // A picture opens the canvas before it is attached; the rest go straight on.
  const annotate = useAnnotations(accept)
  const drop = useFileDrop(annotate.add)
  const open = () => {
    setOpened(t.body)
    setBody(t.body)
    setEditing(true)
  }
  // The editor is locked while the save is on its way, so nothing typed then can be lost when it closes. It
  // closes once the save is answered: a save that fails keeps the text, so Save can be pressed again.
  const save = async () => {
    if (saving) return
    if (body !== opened) {
      setSaving(true)
      try {
        await onSave(body)
      } catch {
        return
      } finally {
        setSaving(false)
      }
    }
    setEditing(false)
  }
  return (
    <section
      {...drop.props}
      className={cn('group rounded-lg border p-4', drop.className)}
      aria-label={tr('ticketPage.instructions')}
    >
      <div className="mb-2 flex items-center gap-3">
        <h2 className="text-sm font-medium">{tr('ticketPage.instructions')}</h2>
        {/* The attach and edit buttons show while the card is hovered, or when one of them has keyboard focus;
            their labels are for screen readers only. */}
        <div className="ml-auto flex items-center gap-1 text-xs text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              const files = Array.from(e.target.files ?? [])
              if (files.length) annotate.add(files)
              e.target.value = ''
            }}
          />
          {!editing && (
            <>
              <Tip content={attaching > 0 ? tr('ticketPage.attaching') : tr('ticketPage.attach')}>
                <Button type="button" variant="ghost" size="xs" onClick={() => fileInput.current?.click()}>
                  <Paperclip />
                  <span className="sr-only">
                    {attaching > 0 ? tr('ticketPage.attaching') : tr('ticketPage.attach')}
                  </span>
                </Button>
              </Tip>
              <Tip content={tr('ticketPage.edit')}>
                <Button type="button" variant="ghost" size="xs" onClick={open}>
                  <Pencil />
                  <span className="sr-only">{tr('ticketPage.edit')}</span>
                </Button>
              </Tip>
            </>
          )}
        </div>
      </div>
      {editing ? (
        <div className="space-y-2">
          <div inert={saving}>
            <RichEditor
              value={body}
              onChange={setBody}
              onFiles={(files) => annotate.add(files)}
              onAttach={() => fileInput.current?.click()}
              attaching={attaching > 0}
              onSubmit={save}
              onCancel={() => setEditing(false)}
              autoFocus
              minHeight="min-h-40"
              label={tr('ticketPage.instructions')}
              placeholder={tr('ticketPage.instructionsPlaceholder')}
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={saving}
              onClick={() => setEditing(false)}
            >
              {tr('instructions.cancel')}
            </Button>
            <Button type="button" size="sm" disabled={saving} onClick={save}>
              {tr('instructions.save')}
            </Button>
          </div>
        </div>
      ) : t.body ? (
        <>
          {/* Clicking the text edits it; a link inside still opens. */}
          <Tip content={tr('instructions.clickToEdit')}>
            <div
              role="button"
              tabIndex={0}
              className="cursor-text rounded-md hover:bg-muted/30"
              onClick={(e) => {
                if (!(e.target as HTMLElement).closest('a, img')) open()
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') open()
              }}
            >
              <div className={cn(!expanded && 'max-md:max-h-64 max-md:overflow-hidden')}>
                <Markdown>{t.body}</Markdown>
              </div>
            </div>
          </Tip>
          {t.body.length > 600 && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="mt-2 md:hidden"
              onClick={() => setExpanded((v) => !v)}
            >
              {expanded ? tr('ticketPage.showLess') : tr('ticketPage.showFull')}
            </Button>
          )}
        </>
      ) : (
        <button type="button" onClick={open} className="text-sm text-muted-foreground hover:text-foreground">
          {tr('instructions.empty')}
        </button>
      )}
      {t.attachments.length > 0 && (
        <div className="mt-3 border-t pt-3">
          <Attachments items={t.attachments} />
          <ul className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
            {t.attachments.map((a) => (
              <li key={a.id} className="inline-flex items-center gap-1">
                <span className="max-w-48 truncate">{a.name}</span>
                <Tip content={tr('ticketPage.removeNamed', { name: a.name })}>
                  <button
                    type="button"
                    aria-label={tr('ticketPage.removeNamed', { name: a.name })}
                    className="hover:text-destructive"
                    onClick={() => detach.mutate(a.id)}
                  >
                    <X className="size-3" />
                  </button>
                </Tip>
              </li>
            ))}
          </ul>
        </div>
      )}
      <AnnotateImage
        file={annotate.current}
        onAttach={annotate.attach}
        onAttachOriginal={annotate.attachOriginal}
        onCancel={annotate.cancel}
        finalFocus={annotate.finalFocus}
      />
    </section>
  )
}

/** Told when the board has answered a save (its error is set when it refused it). */
type RepoSaveAnswer = { onSettled: (data: unknown, error: unknown) => void }

/** A repo of the ticket as a write of its repos names it: `branch` only when it was picked here. */
type RepoInput = { repoId: number; branch?: string }

/**
 * A repo as a write of the ticket's repos names it: its id alone, so the branch, base and PR the server
 * has for it stay as they are (this page's copy of them may be older than an agent's write).
 */
const repoInput = (r: { repoId: number }): RepoInput => ({ repoId: r.repoId })

/**
 * The ticket's repos beyond the primary (the Repository field above): each with its own branch, and
 * a way to take one off or add another repo of the project. Each change saves the whole list.
 */
function OtherRepos({
  t,
  repos,
  onSave,
}: {
  t: TicketFull
  repos: { id: number; name: string }[]
  onSave: (p: Record<string, unknown>, opts: RepoSaveAnswer) => void
}) {
  const { t: tr } = useTranslation()
  const others = t.repos.filter((r) => !r.primary)
  const addable = repos.filter((r) => !t.repos.some((x) => x.repoId === r.id))
  // A branch typed by hand saves once typing stops, as the primary's does.
  const timers = useRef<Record<number, ReturnType<typeof setTimeout>>>({})
  // The list the next save sends: every change made here, on top of the board's (a change saved a moment
  // ago may not be in the ticket read yet). It is read again from the board only while nothing waits: no
  // branch waiting for its save and no save on its way.
  const list = useRef<RepoInput[]>(t.repos.map(repoInput))
  const board = useRef(list.current)
  const sending = useRef(0)
  const refused = useRef(false)
  const idle = () => !sending.current && !Object.keys(timers.current).length
  useEffect(() => {
    board.current = t.repos.map(repoInput)
    if (idle()) list.current = board.current
  }, [t.repos])
  const save = (next: RepoInput[]) => {
    list.current = next
    sending.current += 1
    onSave(
      { repos: next },
      {
        onSettled: (_data, error) => {
          sending.current -= 1
          // A save the board refused left the ticket as it was: the list goes back to the board's, so a later
          // save does not send a repo or branch that is not there.
          if (error) refused.current = true
          if (!idle()) return
          // The branches picked here are on the board now: a later save must not send them again over a newer one.
          list.current = refused.current ? board.current : list.current.map(repoInput)
          refused.current = false
        },
      },
    )
  }
  const [typed, setTyped] = useState<Record<number, string>>({})
  const setBranch = (repoId: number, branch: string) => {
    setTyped((b) => ({ ...b, [repoId]: branch }))
    clearTimeout(timers.current[repoId])
    timers.current[repoId] = setTimeout(() => {
      delete timers.current[repoId]
      save(list.current.map((r) => (r.repoId === repoId ? { repoId, branch } : r)))
      setTyped(({ [repoId]: _done, ...rest }) => rest)
    }, 700)
  }
  return (
    <div className="space-y-2">
      <Tip content={tr('ticketPage.otherReposTip')}>
        <Label className="text-xs text-muted-foreground">{tr('ticketPage.otherRepos')}</Label>
      </Tip>
      {others.map((r) => (
        <div
          key={r.repoId}
          className="space-y-1"
          role="group"
          aria-label={tr('ticketPage.repositoryNamed', { name: r.name })}
        >
          <div className="flex items-center gap-2">
            <Label htmlFor={`branch-${r.repoId}`} className="font-mono text-xs">
              {r.name}
            </Label>
            <Tip content={tr('ticketPage.takeOffTip', { name: r.name })}>
              <button
                type="button"
                className="ml-auto text-muted-foreground hover:text-foreground"
                aria-label={tr('ticketPage.removeNamed', { name: r.name })}
                onClick={() => {
                  // A branch still waiting to be saved for this repo is dropped: it must not put the repo back.
                  clearTimeout(timers.current[r.repoId])
                  delete timers.current[r.repoId]
                  setTyped(({ [r.repoId]: _gone, ...rest }) => rest)
                  save(list.current.filter((x) => x.repoId !== r.repoId))
                }}
              >
                <X className="size-3.5" />
              </button>
            </Tip>
          </div>
          <BranchSelect
            id={`branch-${r.repoId}`}
            value={typed[r.repoId] ?? r.branch}
            repoId={r.repoId}
            optional
            onChange={(v) => setBranch(r.repoId, v)}
          />
        </div>
      ))}
      {addable.length > 0 && (
        <Select
          value=""
          onValueChange={(v) => {
            if (v) save([...list.current, { repoId: Number(v) }])
          }}
          items={Object.fromEntries(addable.map((r) => [String(r.id), r.name]))}
        >
          <SelectTrigger className="w-full" aria-label={tr('ticketPage.addRepo')}>
            <SelectValue placeholder={tr('ticketPage.addRepoPlaceholder')} />
          </SelectTrigger>
          <SelectContent>
            {addable.map((r) => (
              <SelectItem key={r.id} value={String(r.id)}>
                {r.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </div>
  )
}

/** Who, where, and what it needs merged first: each field saves as soon as it changes. */
function Details({
  t,
  git = true,
  onSave,
}: {
  t: TicketFull
  /** Whether the project has a git side: its repository, branch, base branch and needs show only then. */
  git?: boolean
  onSave: (p: Record<string, unknown>, opts?: RepoSaveAnswer) => void
}) {
  const { t: tr } = useTranslation()
  const { data: project } = useProject(t.projectId)
  const repos = project?.repos ?? []
  const folders = project?.folders ?? []
  const repoId = String(t.repoId ?? repos[0]?.id ?? '')
  const workflows = useWorkflowChoices(t.projectId)
  const workflowPick = workflows.pickOf(t.workflowPreset)
  const [branch, setBranch] = useState(t.branch)
  const [baseBranch, setBaseBranch] = useState(t.baseBranch)
  // A branch typed by hand (when the repo's branches cannot be listed) saves once typing stops.
  const timers = useRef<Record<string, ReturnType<typeof setTimeout>>>({})
  const later = (field: 'branch' | 'baseBranch', value: string) => {
    clearTimeout(timers.current[field])
    timers.current[field] = setTimeout(() => onSave({ [field]: value }), 700)
  }
  // Agents change these too; follow the ticket unless a field is being typed in.
  useEffect(() => setBranch(t.branch), [t.branch])
  useEffect(() => setBaseBranch(t.baseBranch), [t.baseBranch])
  return (
    <section className="space-y-3 rounded-lg border p-3" aria-label={tr('ticketPage.details')}>
      <div className="space-y-1">
        <Label htmlFor="assignee" className="text-xs text-muted-foreground">
          {tr('ticketPage.assignee')}
          {t.reserved && (
            <Tip content={tr('ticketPage.reservedTip')}>
              <span className="ml-auto inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 font-normal">
                <Lock className="size-3" /> {tr('ticketPage.reserved')}
              </span>
            </Tip>
          )}
        </Label>
        <AssigneeSelect id="assignee" value={t.assignee} onChange={(assignee) => onSave({ assignee })} />
      </div>
      {!git && folders.length > 0 && (
        <div className="space-y-1">
          <Label htmlFor="folder" className="text-xs text-muted-foreground">
            {tr('ticketPage.folder')}
          </Label>
          <Select
            value={t.folderId === null ? 'none' : String(t.folderId)}
            onValueChange={(v) => {
              const folderId = v === 'none' ? null : Number(v)
              if (folderId !== t.folderId) onSave({ folderId })
            }}
            items={{
              none: tr('ticketPage.noFolder'),
              ...Object.fromEntries(folders.map((f) => [String(f.id), f.name])),
            }}
          >
            <SelectTrigger id="folder" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">{tr('ticketPage.noFolder')}</SelectItem>
              {folders.map((f) => (
                <SelectItem key={f.id} value={String(f.id)}>
                  {f.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
      {git && repos.length > 1 && (
        <div className="space-y-1">
          <Label htmlFor="repo" className="text-xs text-muted-foreground">
            {tr('ticketPage.repository')}
          </Label>
          <Select
            value={repoId}
            onValueChange={(v) => {
              if (!v || v === repoId) return
              // One of the ticket's other repos becomes its primary; any other repo replaces the primary.
              const picked = t.repos.find((r) => r.repoId === Number(v))
              onSave(
                picked
                  ? { repos: [picked, ...t.repos.filter((r) => r !== picked)].map(repoInput) }
                  : { repoId: Number(v) },
              )
            }}
            items={Object.fromEntries(repos.map((r) => [String(r.id), r.name]))}
          >
            <SelectTrigger id="repo" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {repos.map((r) => (
                <SelectItem key={r.id} value={String(r.id)}>
                  {r.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
      {git && (
        <div className="space-y-1">
          <Label htmlFor="branch" className="text-xs text-muted-foreground">
            {tr('ticketPage.branch')}
          </Label>
          <BranchSelect
            id="branch"
            value={branch}
            repoId={repoId}
            optional
            onChange={(v) => {
              setBranch(v)
              if (v !== t.branch) later('branch', v)
            }}
          />
        </div>
      )}
      {git && (
        <div className="space-y-1">
          <Label htmlFor="base" className="text-xs text-muted-foreground">
            {tr('ticketPage.baseBranch')}
          </Label>
          <BranchSelect
            id="base"
            value={baseBranch}
            repoId={repoId}
            onChange={(v) => {
              setBaseBranch(v)
              if (v && v !== t.baseBranch) later('baseBranch', v)
            }}
          />
        </div>
      )}
      {git && repos.length > 1 && !t.prId && <OtherRepos t={t} repos={repos} onSave={onSave} />}
      {git && (
        <div className="space-y-1">
          <Label htmlFor="workflow" className="text-xs text-muted-foreground">
            {tr('ticketPage.workflow')}
          </Label>
          <WorkflowSelect
            id="workflow"
            projectId={t.projectId}
            value={t.workflowPreset}
            onChange={(preset) => onSave({ workflowPreset: preset })}
            className="w-full"
          />
          <p className="text-xs text-muted-foreground wrap-anywhere" data-workflow-line>
            {workflowPick.kind === 'own'
              ? tr('ticketPage.workflowOwn', { workflow: workflowPick.label })
              : workflowPick.kind === 'deleted'
                ? tr('ticketPage.workflowDeleted', { workflow: workflows.activeLabel })
                : workflowPick.kind === 'notOffered'
                  ? tr('ticketPage.workflowNotOffered', { workflow: workflows.activeLabel })
                  : tr('ticketPage.workflowProject', { workflow: workflows.activeLabel })}{' '}
            <Link
              to="/projects/$id/workflow"
              params={{ id: String(t.projectId) }}
              search={{
                preset: workflowPick.kind === 'own' ? t.workflowPreset! : workflows.active,
                complexity: t.complexity,
              }}
              className="underline underline-offset-2 hover:text-foreground"
            >
              {tr('ticketPage.workflowSteps')}
            </Link>
          </p>
        </div>
      )}
      {git && (
        <div className="space-y-1">
          <Tip content={tr('ticketPage.needsTip')}>
            <Label htmlFor="needs" className="text-xs text-muted-foreground">
              {tr('ticketPage.needs')}
              {t.neededBy.length > 0 && (
                <span className="ml-auto font-normal">
                  {tr('ticketPage.neededBy')}{' '}
                  {t.neededBy.map((n, i) => (
                    <span key={n.id}>
                      {i > 0 && ', '}
                      <Tip content={n.title}>
                        <Link
                          to="/projects/$id/features/$ticketId"
                          params={{ id: String(t.projectId), ticketId: String(n.id) }}
                          className="hover:text-foreground hover:underline"
                        >
                          #{n.id}
                        </Link>
                      </Tip>
                    </span>
                  ))}
                </span>
              )}
            </Label>
          </Tip>
          <NeedsField t={t} onSave={(change) => onSave(change)} />
        </div>
      )}
    </section>
  )
}

/**
 * The ticket's tasks, two levels: each top-level task with its subtasks indented under it, and a way
 * to add subtasks to a top-level task. The counter takes in tasks and subtasks alike. The top level
 * holds the phases (a new ticket starts with its project's: Implementation, then the hand-off's) and
 * the concrete steps go under Implementation, as the empty state and the add field say. Any task can
 * be tagged blocked on the human, with what they must do; a task shows how many of its subtasks are.
 */
const Tasks = memo(function Tasks({ t, onChange }: { t: TicketFull; onChange: () => void }) {
  const { t: tr } = useTranslation()
  // A project with no software kind has no git phases to name: its hints list only its own.
  const { data: project } = useProject(t.projectId)
  const gitless = !hasGitSide(project?.kinds)
  const [text, setText] = useState('')
  // The task whose "add a subtask" field is open, and what is typed in it.
  const [subtaskOf, setSubtaskOf] = useState<number | null>(null)
  const [subtext, setSubtext] = useState('')
  // The task being marked blocked, and the reason typed for it.
  const [blocking, setBlocking] = useState<number | null>(null)
  const [reason, setReason] = useState('')
  const onError = (err: unknown) => toast.error(errorMessage(err))
  const add = useMutation({
    mutationFn: (v: { text: string; parentTaskId?: number }) =>
      post(`/api/tickets/${t.id}/tasks`, { tasks: [v.text], parentTaskId: v.parentTaskId }),
    onSuccess: (_data, v) => {
      // What was typed after the send stays in the field.
      if (v.parentTaskId) setSubtext((s) => leftAfterSending(s, v.text))
      else setText((s) => leftAfterSending(s, v.text))
      onChange()
    },
    onError,
  })
  const toggle = useMutation({
    mutationFn: (v: { id: number; done: boolean }) => patch(`/api/tasks/${v.id}`, { done: v.done }),
    onSuccess: onChange,
    onError,
  })
  const remove = useMutation({
    mutationFn: (id: number) => del(`/api/tasks/${id}`),
    onSuccess: onChange,
    onError,
  })
  // Tagging a done task reopens it, and ticking a blocked one clears the tag: the server keeps both.
  const tag = useMutation({
    mutationFn: (v: { id: number; blocked: boolean; reason?: string }) =>
      patch(
        `/api/tasks/${v.id}`,
        v.blocked && v.reason ? { blocked: true, blockedReason: v.reason } : { blocked: v.blocked },
      ),
    onSuccess: (_data, v) => {
      if (v.blocked) setBlocking(null)
      onChange()
    },
    onError,
  })
  const pct = t.progress.total ? Math.round((100 * t.progress.done) / t.progress.total) : 0
  const row = (task: TicketFull['tasks'][number], subtask: boolean) => {
    const blockedSubtasks = subtask ? 0 : t.tasks.filter((s) => s.parentId === task.id && s.blocked).length
    // A phase the board ticks from git, GitHub, the previews or the posts: no tick by hand.
    const auto = task.auto ? autoPhaseOf(task) : null
    return (
      // A summary's blocked task lands here as #task-<id> (src/lib/reveal.ts).
      <div id={`task-${task.id}`} className="scroll-mt-[calc(var(--ticket-header,4rem)+1rem)]">
        <div className="group flex items-center gap-2">
          <Checkbox
            checked={task.done}
            disabled={auto !== null}
            onCheckedChange={(v) => toggle.mutate({ id: task.id, done: Boolean(v) })}
            aria-label={task.text}
          />
          <span className={task.done ? 'text-muted-foreground line-through' : ''}>{task.text}</span>
          {auto && (
            <Tip content={tr(`ticketPage.autoTip.${auto}`)}>
              <span
                role="img"
                tabIndex={0}
                aria-label={tr('ticketPage.tickedAuto')}
                className="shrink-0 text-muted-foreground"
              >
                <RefreshCw className="size-3.5" />
              </span>
            </Tip>
          )}
          {task.blocked && <span className={BLOCKED_CHIP}>{tr('ticketPage.blocked')}</span>}
          {blockedSubtasks > 0 && (
            <span className={BLOCKED_CHIP}>
              {tr('ticketPage.subtasksBlocked', { count: blockedSubtasks })}
            </span>
          )}
          <span className="ml-auto flex items-center gap-1 opacity-100 md:opacity-0 md:group-hover:opacity-100 md:focus-within:opacity-100">
            {/* Tagging a done phase blocked would untick it by hand. */}
            {!(auto && task.done) && (
              <Tip
                content={
                  task.blocked
                    ? tr('ticketPage.unblock', { name: task.text })
                    : tr('ticketPage.markBlockedNamed', { name: task.text })
                }
              >
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={() => {
                    if (task.blocked) tag.mutate({ id: task.id, blocked: false })
                    else {
                      setBlocking(task.id)
                      setReason('')
                    }
                  }}
                  aria-label={
                    task.blocked
                      ? tr('ticketPage.unblock', { name: task.text })
                      : tr('ticketPage.markBlockedNamed', { name: task.text })
                  }
                >
                  <Hand
                    className={cn(
                      'size-3.5',
                      task.blocked ? 'text-amber-600 dark:text-amber-400' : 'text-muted-foreground',
                    )}
                  />
                </Button>
              </Tip>
            )}
            {!subtask && (
              <Tip content={tr('ticketPage.addSubtask')}>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={() => {
                    setSubtaskOf(task.id)
                    setSubtext('')
                  }}
                  aria-label={tr('ticketPage.addSubtaskTo', { name: task.text })}
                >
                  <ListPlus className="size-3.5 text-muted-foreground" />
                </Button>
              </Tip>
            )}
            <Tip
              content={
                subtask || !t.tasks.some((s) => s.parentId === task.id)
                  ? tr('ticketPage.removeTask')
                  : tr('ticketPage.removeTaskSubtasks')
              }
            >
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={() => remove.mutate(task.id)}
                aria-label={tr('ticketPage.removeNamed', { name: task.text })}
              >
                <X className="size-3.5 text-muted-foreground" />
              </Button>
            </Tip>
          </span>
        </div>
        {task.blocked && task.blockedReason && (
          <p className="mt-0.5 ml-6 text-xs break-words text-amber-700 dark:text-amber-400">
            <Markdown inline>{task.blockedReason}</Markdown>
          </p>
        )}
        {blocking === task.id && (
          <form
            className="mt-1.5 ml-6 flex gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              tag.mutate({ id: task.id, blocked: true, reason: reason.trim() })
            }}
          >
            <Input
              autoFocus
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setBlocking(null)
              }}
              maxLength={500}
              placeholder={tr('ticketPage.blockedPlaceholder')}
              aria-label={tr('ticketPage.whyBlocked', { name: task.text })}
              className="h-7"
            />
            <Button type="submit" size="sm" variant="outline" disabled={tag.isPending}>
              <Hand data-icon="inline-start" /> {tr('ticketPage.markBlocked')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setBlocking(null)}
              aria-label={tr('common.close')}
            >
              <X />
            </Button>
          </form>
        )}
      </div>
    )
  }
  return (
    // A link lands on it as #tasks (src/lib/reveal.ts), below the ticket page's stuck header.
    <section
      id="tasks"
      className="scroll-mt-[calc(var(--ticket-header,4rem)+1rem)] rounded-lg border p-4"
      aria-label={tr('ticketPage.tasks')}
    >
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-sm font-medium">{tr('ticketPage.tasks')}</h2>
        <span className="text-xs tabular-nums text-muted-foreground">
          {t.progress.done}/{t.progress.total} · {pct}%
        </span>
      </div>
      <div className="mb-3 h-1.5 overflow-hidden rounded-full bg-muted">
        <div className="h-full bg-primary transition-all" style={{ width: `${pct}%` }} />
      </div>
      {t.tasks.length === 0 && (
        <p className="text-sm text-muted-foreground">
          {tr(gitless ? 'ticketPage.noTasksNoGit' : 'ticketPage.noTasks')}
        </p>
      )}
      <ul className="space-y-1.5">
        {t.tasks
          .filter((task) => !task.parentId)
          .map((task) => {
            const subtasks = t.tasks.filter((s) => s.parentId === task.id)
            return (
              <li key={task.id} className="text-sm">
                {row(task, false)}
                {subtasks.length > 0 && (
                  <ul
                    className="mt-1.5 ml-6 space-y-1.5"
                    aria-label={tr('ticketPage.subtasksOf', { name: task.text })}
                  >
                    {subtasks.map((s) => (
                      <li key={s.id}>{row(s, true)}</li>
                    ))}
                  </ul>
                )}
                {subtaskOf === task.id && (
                  <form
                    className="mt-1.5 ml-6 flex gap-2"
                    onSubmit={(e) => {
                      e.preventDefault()
                      // A second Enter while the first is on its way adds nothing: the phase would be added twice.
                      if (subtext.trim() && !add.isPending)
                        add.mutate({ text: subtext, parentTaskId: task.id })
                    }}
                  >
                    <Input
                      autoFocus
                      value={subtext}
                      onChange={(e) => setSubtext(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') setSubtaskOf(null)
                      }}
                      placeholder={tr('ticketPage.addSubtask')}
                      aria-label={tr('ticketPage.newSubtaskOf', { name: task.text })}
                      className="h-7"
                    />
                    <Button type="submit" size="sm" variant="outline" disabled={!subtext.trim()}>
                      <Plus data-icon="inline-start" /> {tr('ticketPage.add')}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => setSubtaskOf(null)}
                      aria-label={tr('common.close')}
                    >
                      <X />
                    </Button>
                  </form>
                )}
              </li>
            )
          })}
      </ul>
      <form
        className="mt-3 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          // A second Enter while the first is on its way adds nothing: the phase would be added twice.
          if (text.trim() && !add.isPending) add.mutate({ text })
        }}
      >
        <Input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={tr(gitless ? 'ticketPage.addPhaseNoGit' : 'ticketPage.addPhase')}
          className="h-8"
        />
        <Button type="submit" size="sm" variant="outline" disabled={!text.trim()}>
          <Plus data-icon="inline-start" /> {tr('ticketPage.add')}
        </Button>
      </form>
    </section>
  )
})

const BLOCKED_CHIP =
  'shrink-0 rounded bg-amber-500/10 px-1.5 py-0.5 text-[11px] leading-none font-medium text-amber-700 dark:text-amber-400'

/** One row of filter chips: "All" clears it, each chip toggles; a chip with nothing to show dims. */
function FilterRow<K extends string>({
  label,
  chips,
  active,
  onToggle,
  onClear,
}: {
  label: string
  chips: { key: K; label: ReactNode; count: number }[]
  active: K[]
  onToggle: (key: K) => void
  onClear: () => void
}) {
  const { t: tr } = useTranslation()
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-xs">
      <span className="w-16 shrink-0 text-muted-foreground">{label}</span>
      <button
        type="button"
        onClick={onClear}
        className={`rounded-full border px-2.5 py-0.5 transition-colors ${
          active.length ? 'text-muted-foreground hover:text-foreground' : 'border-foreground/40 bg-muted'
        }`}
      >
        {tr('ticketPage.all')}
      </button>
      {chips.map((c) => {
        const on = active.includes(c.key)
        return (
          <button
            key={c.key}
            type="button"
            aria-pressed={on}
            onClick={() => onToggle(c.key)}
            className={`inline-flex items-center gap-1 rounded-full border px-1 py-0.5 pr-2.5 transition-colors ${
              on ? 'border-foreground/40 bg-muted' : 'border-transparent hover:border-border'
            } ${(active.length && !on) || c.count === 0 ? 'opacity-50 hover:opacity-100' : ''}`}
          >
            {c.label}
            <span className="tabular-nums text-muted-foreground">{c.count}</span>
          </button>
        )
      })}
    </div>
  )
}

/** "‹ 3 of 12 ›" among the parent's lanes, in the list's order and under its filter. */
function LaneNav({
  projectId,
  lanes,
  id,
  filter,
}: {
  projectId: string
  lanes: TicketFull['lanes']
  id: number
  filter: LaneFilter
}) {
  const { t: tr } = useTranslation()
  const stages = useStages(projectId)
  const { prev, next, index, count, filtered } = laneNeighbours(lanes, stages, id, filter)
  return (
    <StepNav
      projectId={projectId}
      prev={prev}
      next={next}
      search={laneSearch(filter)}
      noun={tr('ticketPage.nounLane')}
    >
      {index >= 0 ? tr('ticketPage.laneOf', { n: index + 1, count }) : tr('ticketBoard.lanes', { count })}
      {filtered && ` ${tr('ticketPage.filtered')}`}
    </StepNav>
  )
}

declare module '@tanstack/react-router' {
  interface HistoryState {
    /** The tickets ‹ › were stepping through on the ticket page this one was stepped to from. */
    stepList?: StepList
  }
}

/**
 * The same steps while the ticket is on its way, from the lists this browser has: a reader going through a column
 * presses on without waiting for each one.
 */
function ArrivingSteps({
  projectId,
  ticketId,
  search,
}: {
  projectId: string
  ticketId: string
  search: LaneSearch
}) {
  const known = useKnownTicket(projectId, ticketId)
  const { data: board } = useQuery({ ...ticketsQuery(projectId, 'root'), enabled: false })
  const { data: parent } = useQuery({ ...ticketQuery(known?.parentId ?? 0), enabled: false })
  if (!known || known.prId) return null
  if (known.parentId)
    return (
      parent && (
        <LaneNav projectId={projectId} lanes={parent.lanes} id={known.id} filter={laneFilter(search)} />
      )
    )
  const row = board?.find((t) => t.id === known.id)
  return (
    board &&
    row && <StageNav key={row.id} projectId={projectId} tickets={board} t={row} pageIsNewer={false} />
  )
}

/**
 * "‹ 3 of 7 in In progress ›" among the top-level tickets in a board column, in its order: the list the
 * reader stepped here through, else this ticket's column. The list holds on through stage changes, like
 * the lanes do: a ticket moved out of its stage, this one too, keeps its place in it until the reader
 * leaves the steps. This ticket's own stage and place come from whichever was read last, its page or
 * the board's list: the page has a stage change made here before the list catches up, and the list has
 * a placement made on the board, which ranks the tickets above the moved one too, before their pages
 * are read again.
 */
function StageNav({
  projectId,
  tickets,
  t,
  pageIsNewer,
}: {
  projectId: string
  tickets: TicketRow[]
  t: TicketFull | TicketRow
  pageIsNewer: boolean
}) {
  const { t: tr } = useTranslation()
  const stages = useStages(projectId)
  const stepped = useLocation({ select: (l) => l.state.stepList })
  // The list as this page last had it (the page is keyed by ticket), so moving this ticket keeps it.
  const [kept, setKept] = useState<StepList>()
  const listed = tickets.find((x) => x.id === t.id)
  const self = pageIsNewer || !listed ? t : listed
  const rows = [...tickets.filter((x) => x.id !== t.id && x.parentId === null), self]
  const around = columnNeighbours(rows, t.id, kept ?? stepped)
  const list = around?.list
  const same = list && kept && list.stage === kept.stage && list.ids.join() === kept.ids.join()
  useEffect(() => {
    if (list && !same) setKept(list)
  }, [list, same])
  if (!around || !list) return null
  const stage = stageOf(stages, list.stage)
  return (
    <StepNav
      projectId={projectId}
      prev={around.prev}
      next={around.next}
      state={{ stepList: list }}
      noun={tr('ticketPage.nounTicketIn', { stage: stage.name })}
    >
      {tr('ticketPage.stageOf', { n: around.index + 1, count: around.count, stage: stage.name })}
    </StepNav>
  )
}

type Step = { id: number; title: string } | null

/** Focus on something that takes typing or its own keys: `[` and `]` are left to it. */
const keepsKeys = (el: EventTarget | null) =>
  el instanceof HTMLElement &&
  (el.isContentEditable ||
    Boolean(
      el.closest(
        'input, textarea, select, [role="dialog"], [role="alertdialog"], [role="listbox"], [role="menu"]',
      ),
    ))

/**
 * "‹ label ›": links to the previous and next ticket, each titled with its ticket, greyed out at the
 * ends. `[` and `]` follow them too, unless the reader is typing.
 */
function StepNav({
  projectId,
  prev,
  next,
  search = {},
  state,
  noun,
  children,
}: {
  projectId: string
  prev: Step
  next: Step
  search?: LaneSearch
  /** History state for the page stepped to. */
  state?: HistoryState
  noun: string
  children: ReactNode
}) {
  const navigate = useNavigate()
  const { t: tr } = useTranslation()
  // One put away has other neighbours than the ticket on the screen.
  const shown = useContext(Shown)
  useEffect(() => {
    if (!shown) return
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || e.ctrlKey || e.metaKey || e.altKey || keepsKeys(e.target)) return
      const to = e.key === '[' ? prev : e.key === ']' ? next : null
      if (!to) return
      e.preventDefault()
      navigate({
        to: '/projects/$id/features/$ticketId',
        params: { id: projectId, ticketId: String(to.id) },
        search,
        state,
      })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [shown, navigate, projectId, prev, next, search, state])
  const step = (to: Step, dir: 'prev' | 'next') => {
    const icon = dir === 'prev' ? <ChevronLeft className="size-4" /> : <ChevronRight className="size-4" />
    return to ? (
      <Tip content={`#${to.id} ${to.title}`}>
        <Link
          to="/projects/$id/features/$ticketId"
          params={{ id: projectId, ticketId: String(to.id) }}
          search={search}
          state={state}
          className="inline-flex size-7 shrink-0 items-center justify-center rounded-md border hover:bg-muted hover:text-foreground"
          aria-label={tr(dir === 'prev' ? 'ticketPage.previousNoun' : 'ticketPage.nextNoun', { noun })}
          aria-keyshortcuts={dir === 'prev' ? '[' : ']'}
        >
          {icon}
        </Link>
      </Tip>
    ) : (
      <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-md border opacity-40">
        {icon}
      </span>
    )
  }
  return (
    <span className="ml-auto inline-flex min-w-0 items-center gap-2 text-xs">
      {step(prev, 'prev')}
      <Tip content={tr('ticketPage.stepKeysTip')}>
        <span className="min-w-0 tabular-nums wrap-anywhere">{children}</span>
      </Tip>
      {step(next, 'next')}
    </span>
  )
}

function Lanes({
  t,
  filter: wanted,
  onFilter,
}: {
  t: TicketFull
  filter: LaneFilter
  onFilter: (f: LaneFilter) => void
}) {
  const { t: tr } = useTranslation()
  const stages = useStages(t.projectId)
  const kindOf = (l: { status: string }) => stageOf(stages, l.status).kind
  const done = t.lanes.filter((l) => kindOf(l) === 'done').length
  const cancelled = t.lanes.filter((l) => kindOf(l) === 'cancelled').length
  // Filter by stage and tag: within a row any picked chip matches, across rows all must.
  // Each row counts the lanes the other rows let through, so a number is what clicking it would show.
  const filter = effectiveFilter(t.lanes, wanted)
  const toggled = <T,>(list: T[], key: T) =>
    list.includes(key) ? list.filter((x) => x !== key) : [...list, key]

  const tagCounts = new Map<string, { tag: string; count: number }>()
  for (const l of t.lanes)
    for (const tag of l.tags) {
      const key = tag.toLowerCase()
      const entry = tagCounts.get(key) ?? { tag, count: 0 }
      if (stageOk(l, filter)) entry.count++
      tagCounts.set(key, entry)
    }
  const tags = [...tagCounts.values()].sort((a, b) => compareTags(a.tag, b.tag))
  const stageChips = laneStageOrder(stages)
    .filter((s) => t.lanes.some((l) => l.status === s.key))
    .map((s) => ({
      key: s.key,
      label: (
        <span className={`rounded-full px-1.5 py-px text-[11px] font-medium ${stageBadge(s)}`}>{s.name}</span>
      ),
      count: t.lanes.filter((l) => l.status === s.key && tagOk(l, filter)).length,
    }))
  const filtering = isFiltering(filter)
  const lanes = sortLanes(
    t.lanes.filter((l) => stageOk(l, filter) && tagOk(l, filter)),
    stages,
  )
  // The rows arrive one after the other the first time, and travel when a filter or a change reorders them.
  const laneList = useRef<HTMLUListElement>(null)
  const stagger = useStagger(laneList, lanes.length > 0)
  useFlip(laneList, lanes.map((l) => l.id).join(','))
  return (
    <section className="rounded-lg border p-4">
      <div className="mb-3 flex items-center gap-3">
        <h2 className="inline-flex items-center gap-1.5 text-sm font-medium">
          <Layers className="size-4 text-muted-foreground" /> {tr('layoutEditor.element.ticket.lanes')}
        </h2>
        {t.lanes.length > 0 && (
          <span className="text-xs tabular-nums text-muted-foreground">
            {tr('ticketPage.lanesProgress', { done, total: t.lanes.length - cancelled })}
            {cancelled > 0 && ` · ${tr('ticketPage.lanesCancelled', { count: cancelled })}`}
            {t.rollup.total > t.progress.total &&
              ` · ${tr('ticketPage.allTasks', { done: t.rollup.done, total: t.rollup.total })}`}
          </span>
        )}
        <div className="ml-auto">
          <NewTicket projectId={String(t.projectId)} parent={t} />
        </div>
      </div>
      {t.lanes.length === 0 ? (
        <p className="text-sm text-muted-foreground">{tr('ticketPage.noLanes')}</p>
      ) : (
        <>
          <div className="mb-3 space-y-1.5">
            <FilterRow
              label={tr('ticketPage.filterStage')}
              chips={stageChips}
              active={filter.stages}
              onToggle={(s) => onFilter({ ...filter, stages: toggled(filter.stages, s) })}
              onClear={() => onFilter({ ...filter, stages: [] })}
            />
            {tags.length > 0 && (
              <FilterRow
                label={tr('ticketPage.filterTags')}
                chips={tags.map(({ tag, count }) => ({
                  key: tag.toLowerCase(),
                  label: <Tag tag={tag} className="rounded-full" />,
                  count,
                }))}
                active={filter.tags}
                onToggle={(key) => onFilter({ ...filter, tags: toggled(filter.tags, key) })}
                onClear={() => onFilter({ ...filter, tags: [] })}
              />
            )}
            {filtering && (
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                {tr('ticketPage.showing', { shown: lanes.length, total: t.lanes.length })}
                <button
                  type="button"
                  className="underline underline-offset-2 hover:text-foreground"
                  onClick={() => onFilter(NO_FILTER)}
                >
                  {tr('ticketPage.clearFilters')}
                </button>
              </div>
            )}
          </div>
          <ul
            ref={laneList}
            data-motion-stagger={stagger || undefined}
            className="divide-y rounded-md border sm:max-h-[36rem] sm:overflow-y-auto"
          >
            {lanes.map((l) => (
              <li
                key={l.id}
                data-flip={l.id}
                className="flex flex-col gap-1 p-3 transition-colors hover:bg-muted/50 sm:flex-row sm:items-start sm:p-0"
              >
                <Link
                  to="/projects/$id/features/$ticketId"
                  params={{ id: String(t.projectId), ticketId: String(l.id) }}
                  search={laneSearch(filter)}
                  className="flex min-w-0 flex-1 flex-col gap-1.5 sm:flex-row sm:items-start sm:gap-3 sm:py-2.5 sm:pr-3 sm:pl-3"
                >
                  <Tip content={stageOf(stages, l.status).name}>
                    <span
                      className={`mt-px w-fit shrink-0 truncate rounded px-1.5 py-0.5 text-center text-[11px] font-medium sm:w-20 ${stageBadge(stageOf(stages, l.status))}`}
                    >
                      {stageOf(stages, l.status).name}
                    </span>
                  </Tip>
                  <div className="min-w-0 flex-1">
                    <div className="text-sm leading-snug">
                      <span className="text-muted-foreground">#{l.id}</span>{' '}
                      <span className={kindOf(l) === 'cancelled' ? 'text-muted-foreground line-through' : ''}>
                        {l.title}
                      </span>
                      {l.tags.length > 0 && (
                        <span className="ml-2 inline-flex flex-wrap gap-1 align-[1px]">
                          {[...l.tags].sort(compareTags).map((tag) => (
                            <Tag key={tag} tag={tag} />
                          ))}
                        </span>
                      )}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                      {l.assignee && <Actor name={l.assignee} truncate short />}
                      {l.branch && (
                        <span className="inline-flex min-w-0 items-center gap-1 font-mono">
                          <GitBranch className="size-3 shrink-0" />{' '}
                          <span className="truncate">{l.branch}</span>
                        </span>
                      )}
                      {l.lanes.total > 0 && (
                        <span className="inline-flex items-center gap-1">
                          <Layers className="size-3" /> {tr('ticketBoard.lanes', { count: l.lanes.total })}
                        </span>
                      )}
                      {l.lastUpdate && (
                        <span className="min-w-0 break-words">
                          {l.lastUpdate.author}:{' '}
                          <Markdown inline links="text">
                            {l.lastUpdate.text}
                          </Markdown>
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="flex shrink-0 flex-row items-center gap-2 text-xs tabular-nums text-muted-foreground sm:flex-col sm:items-end sm:gap-1">
                    {l.rollup.total > 0 && (
                      <span>
                        {l.rollup.done}/{l.rollup.total}
                      </span>
                    )}
                    <span>{ago(l.updatedAt)}</span>
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  )
}

/**
 * When a post was last active: the post itself, or the last reply under it, so a reply brings it up in
 * Main. A decision card keeps its own time: its answer is a reply too.
 */
const lastActivity = (u: UpdateRow) =>
  !u.decision && u.thread.lastAt && u.thread.lastAt > u.createdAt ? u.thread.lastAt : u.createdAt

/** Where this browser keeps when it last opened the Agents tab of a ticket. */
const agentsSeenKey = (ticketId: number) => `ticket-agents-seen:${ticketId}`

/**
 * How many Agents posts are new to this browser: posted after it last opened the tab on this ticket,
 * or, before it ever did, after the human's own last post there (all of them when there is none).
 * Opening the tab marks them seen. Storage is read after mount only, and may be unavailable.
 */
function useNewAgentPosts(t: TicketFull, posts: UpdateRow[], open: boolean) {
  const kind = useActorKinds()
  const [seen, setSeen] = useState<string | null | undefined>(undefined)
  useEffect(() => {
    let saved: string | null = null
    try {
      saved = localStorage.getItem(agentsSeenKey(t.id))
    } catch {}
    setSeen(saved)
  }, [t.id])
  const newest = posts.reduce((m, u) => (u.createdAt > m ? u.createdAt : m), '')
  useEffect(() => {
    if (!open || seen === undefined || !newest || (seen && seen >= newest)) return
    try {
      localStorage.setItem(agentsSeenKey(t.id), newest)
    } catch {}
    setSeen(newest)
  }, [open, newest, seen, t.id])
  if (seen === undefined || open) return 0
  const since =
    seen ?? t.updates.find((u) => !u.lane && !u.via && kind(u.author) === 'human')?.createdAt ?? ''
  return posts.filter((u) => u.createdAt > since).length
}

/**
 * The ticket's feed in two tabs. Main, open on arrival, is the human's: the summary on top, then the
 * decisions still waiting on them, then the posts by their last activity, so a reply brings its post
 * up. Agents is the agents' working record, newest first: progress, the review phases and the
 * builder's notes. The board puts each post in one as it is posted; the box posts
 * in the tab that is open. A post marked progress is a step of the work; one written here is not,
 * until its mark progress action makes it one. Any post can have replies, which stay under it.
 */
const Activity = memo(function Activity({
  t,
  onChange,
  laneFeed,
  onLaneFeed,
}: {
  t: TicketFull
  onChange: () => void
  laneFeed: boolean
  onLaneFeed: (v: boolean) => void
}) {
  const { t: tr } = useTranslation()
  const [body, setBody] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [tab, setTab] = useEntryChoice<FeedTab>(`feed.tab.${t.id}`, 'main', FEED_TABS)
  const fileInput = useRef<HTMLInputElement>(null)
  // A picture opens the canvas before it joins the post's files; the rest go straight in.
  const annotate = useAnnotations((added) => setFiles((prev) => [...prev, ...added]))
  const drop = useFileDrop(annotate.add)

  // A link to a post (or to a reply under one) in the other tab opens that tab, once per link.
  const anchor = useContext(ShownAnchor)
  const anchored = anchorId(anchor?.holder ?? anchor?.target, 'post')
  const linkedTab = anchored === null ? undefined : t.updates.find((u) => u.id === anchored)?.tab
  const shownFor = useRef<string | null>(null)
  useEffect(() => {
    if (!anchor || !linkedTab || shownFor.current === anchor.hash) return
    shownFor.current = anchor.hash
    setTab(linkedTab)
  }, [anchor, linkedTab])

  const send = useMutation({
    mutationFn: async (sent: { body: string; files: File[] }) => {
      const attachmentIds = await uploadAll(sent.files)
      // Said outright: the API makes a post progress unless told otherwise, as agents post.
      return post(`/api/tickets/${t.id}/updates`, { body: sent.body, attachmentIds, progress: false, tab })
    },
    // What was typed after the send stays in the box, and the files added after it stay too.
    onSuccess: (_data, sent) => {
      setBody((b) => leftAfterSending(b, sent.body))
      setFiles((f) => f.filter((x) => !sent.files.includes(x)))
      onChange()
    },
    onError: (err) => toast.error(errorMessage(err)),
  })
  const submit = () => body.trim() && !send.isPending && send.mutate({ body, files })

  // The summary's versions are behind the summary card, not in the feed; a lane's newest one shows
  // in it as a post, marked with its lane.
  const laneSummary = new Map<number, number>()
  for (const u of t.updates)
    if (u.lane && u.summary && !laneSummary.has(u.ticketId)) laneSummary.set(u.ticketId, u.id)
  const shown = t.updates.filter((u) => !u.summary || laneSummary.get(u.ticketId) === u.id)
  const main = shown
    .filter((u) => u.tab === 'main')
    .sort((a, b) => lastActivity(b).localeCompare(lastActivity(a)) || b.id - a.id)
  const agents = shown.filter((u) => u.tab === 'agents')
  // Open decisions on top, newest first among them; the rest keep their order.
  const open = (u: UpdateRow) => u.decision && !u.decidedAt
  const list = tab === 'main' ? main : agents
  const feed = [...list.filter(open), ...list.filter((u) => !open(u))]
  const fresh = useNewAgentPosts(t, agents, tab === 'agents')
  const drawn = useGrowing(
    tab,
    feed.map((u) => u.id),
    anchored,
  )

  return (
    <section>
      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
        <h2 className="text-sm font-medium">{tr('ticketPage.activity')}</h2>
        <Tabs value={tab} onValueChange={(v) => setTab(v as FeedTab)}>
          <TabsList aria-label={tr('ticketPage.feed')}>
            <Tip content={tr('ticketPage.mainTip')}>
              <TabsTrigger value="main" className="after:hidden">
                {tr('ticketPage.main')}
              </TabsTrigger>
            </Tip>
            <Tip content={tr('ticketPage.agentsTip')}>
              <TabsTrigger value="agents" className="after:hidden">
                {tr('ticketPage.agents')}
                {fresh > 0 && (
                  <span
                    aria-label={tr('ticketPage.newCount', { count: fresh })}
                    className="ml-1 rounded-full bg-primary px-1.5 text-xs text-primary-foreground tabular-nums"
                  >
                    {fresh}
                  </span>
                )}
              </TabsTrigger>
            </Tip>
          </TabsList>
        </Tabs>
        {t.lanes.length > 0 && (
          <label className="ml-auto inline-flex items-center gap-2 text-xs text-muted-foreground">
            <Switch size="sm" checked={laneFeed} onCheckedChange={onLaneFeed} />{' '}
            {tr('ticketPage.includeLanePosts')}
          </label>
        )}
      </div>
      <form
        {...drop.props}
        className={cn('mb-4 space-y-2 rounded-lg border p-3', drop.className)}
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <RichEditor
          value={body}
          onChange={setBody}
          onFiles={annotate.add}
          onAttach={() => fileInput.current?.click()}
          onSubmit={submit}
          label={tr('ticketPage.newPost')}
          placeholder={tab === 'main' ? tr('ticketPage.postPlaceholder') : tr('ticketPage.agentsPlaceholder')}
        />
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              const picked = Array.from(e.target.files ?? [])
              if (picked.length) annotate.add(picked)
              // Clear it, so picking a file that was just removed registers again.
              e.target.value = ''
            }}
          />
          <PendingFiles files={files} onChange={setFiles} />
          <Button type="submit" size="sm" className="ml-auto" disabled={!body.trim() || send.isPending}>
            {send.isPending
              ? tr('ticketPage.posting')
              : tab === 'main'
                ? tr('ticketPage.post')
                : tr('ticketPage.postInAgents')}
          </Button>
        </div>
      </form>
      <AnnotateImage
        file={annotate.current}
        onAttach={annotate.attach}
        onAttachOriginal={annotate.attachOriginal}
        onCancel={annotate.cancel}
        finalFocus={annotate.finalFocus}
      />
      {feed.length === 0 ? (
        <Empty>
          {t.updates.length === 0
            ? tr('ticketPage.noPosts')
            : tab === 'main'
              ? tr('ticketPage.noPostsHere')
              : tr('ticketPage.noAgentPosts')}
        </Empty>
      ) : (
        <Timeline order={feed.map((u) => u.id).join(',')}>
          {feed.map((u) =>
            drawn(u.id) ? (
              <FeedRow key={u.id} u={u} projectId={String(t.projectId)} onChange={onChange} />
            ) : (
              <li key={u.id} data-flip={u.id} data-waiting={u.id} style={{ height: waitingHeight(u) }} />
            ),
          )}
        </Timeline>
      )}
    </section>
  )
})

/** The place of a post not drawn yet: as tall as it was here before, else by its text and its files. */
const waitingHeight = (u: UpdateRow) =>
  rowHeight(
    `post-${u.id}`,
    100 + Math.ceil(u.body.length / 90) * 22 + Math.ceil(u.attachments.length / 2) * 300,
  )

/** A post in the feed. Drawn again when it changes, not when anything else on the page does. */
const FeedRow = memo(function FeedRow({
  u,
  projectId,
  onChange,
}: {
  u: UpdateRow
  projectId: string
  onChange: () => void
}) {
  return (
    <TimelineRow
      flip={u.id}
      at={u.createdAt}
      dot={u.progress ? undefined : 'bg-sky-500/70'}
      row={`post-${u.id}`}
    >
      <PostCard u={u} projectId={projectId} onChange={onChange} />
    </TimelineRow>
  )
})

/** The main column's sections that get a tab, with the anchor id the tab jumps to (its area without
 *  the "ticket." prefix). The order is the page's own (`main`), so the strip cannot disagree with it. */
const TAB_AREAS = ['ticket.tasks', 'ticket.timeline', 'ticket.lanes', 'ticket.activity'] as const
type TabArea = (typeof TAB_AREAS)[number]
const hasTab = (id: AreaId<'ticket.main'>): id is TabArea => (TAB_AREAS as readonly string[]).includes(id)
const tabOf = (area: TabArea, tr: TFunction) => ({
  key: area.slice('ticket.'.length),
  label: layoutLabel(area, tr),
})

/**
 * How far below the stuck header's bottom a section's top counts as the one being read: a tab's jump
 * leaves its section 1rem down (its scroll-mt), so the line has to reach that far to agree with the
 * click that brought the page there.
 */
const SPY_LINE = 24

/** How long a click's smooth scroll may take before the spy takes over regardless. */
const SPY_SETTLE_MS = 1200

/**
 * The ticket's sections, one tap away on a phone instead of a long scroll. It rides in the ticket
 * header's step row: at a narrow width the strip scrolls within itself instead of wrapping onto a
 * second line, which would make the stuck header taller. It asks for a share of the row and grows into
 * the spare, so the steps beside it keep enough to wrap a stage name at the character limit in a couple
 * of lines, and both fit at a phone's width.
 *
 * The selected tab also follows the page: scrolling a section's top under the stuck header selects
 * that section's tab, back up too, and the page's end selects its last section. So the strip says
 * where the page is, not only where it was last tapped.
 */
function TicketSectionNav({ items }: { items: readonly { key: string; label: string }[] }) {
  const { t: tr } = useTranslation()
  const [active, setActive] = useState(items[0]?.key ?? '')
  const root = useRef<HTMLDivElement | null>(null)
  // The tab a click asked for, while the scroll it started runs: no section passing the header on the
  // way there is what the human asked for, so the spy stands aside until that scroll has settled.
  const clicked = useRef<string | null>(null)
  // Starts the wait for that scroll to settle; the spy's effect owns it and its cleanup.
  const settleWhenScrolled = useRef<() => void>(() => {})
  // One key per tab in order: the spy restarts only when that order changes, not on every render.
  const order = items.map((i) => i.key).join(' ')

  useEffect(() => {
    const el = root.current
    if (!el) return
    const keys = order.split(' ').filter(Boolean)
    let frame = 0
    let timer: ReturnType<typeof setTimeout> | undefined

    // The section under the header: the last tab whose section starts above the header's bottom, or
    // the last tab at the page's end, where the last section may be too short to reach the line.
    // Read once per frame at most, and never written to the DOM.
    const read = () => {
      frame = 0
      if (keys.length === 0) return
      const line = (el.closest('header')?.getBoundingClientRect().bottom ?? 0) + SPY_LINE
      let at = keys[0]!
      for (const key of keys) {
        const section = document.getElementById(key)
        if (section && section.getBoundingClientRect().top <= line) at = key
      }
      const page = document.documentElement
      if (
        page.scrollHeight > window.innerHeight + 2 &&
        window.scrollY + window.innerHeight >= page.scrollHeight - 2
      )
        at = keys[keys.length - 1]!
      setActive(at)
    }
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(read)
    }

    const settled = () => {
      window.removeEventListener('scrollend', settled)
      if (timer !== undefined) clearTimeout(timer)
      timer = undefined
      if (clicked.current === null) return
      clicked.current = null
      schedule()
    }
    settleWhenScrolled.current = () => {
      window.addEventListener('scrollend', settled, { once: true })
      if (timer !== undefined) clearTimeout(timer)
      timer = setTimeout(settled, SPY_SETTLE_MS)
    }

    // A scroll anywhere counts, a scrolling ancestor's too; each is one read at most.
    const onScroll = () => {
      if (clicked.current === null) schedule()
    }
    window.addEventListener('scroll', onScroll, { passive: true, capture: true })
    window.addEventListener('resize', schedule)
    // Sections grow as their cards load (a feed, a lane list), which moves the ones after them with no
    // scroll at all.
    const resized = new ResizeObserver(schedule)
    for (const key of keys) {
      const section = document.getElementById(key)
      if (section) resized.observe(section)
    }
    read()

    return () => {
      if (frame) cancelAnimationFrame(frame)
      if (timer !== undefined) clearTimeout(timer)
      window.removeEventListener('scroll', onScroll, { capture: true })
      window.removeEventListener('resize', schedule)
      window.removeEventListener('scrollend', settled)
      resized.disconnect()
      settleWhenScrolled.current = () => {}
      // A new effect reads for a new set of sections, and the click that held this one may have been
      // the one that changed them: its hold ends with the effect that took it, or the spy it gates
      // would never read again.
      clicked.current = null
    }
  }, [order])

  const go = (key: string) => {
    setActive(key)
    clicked.current = key
    settleWhenScrolled.current()
    document.getElementById(key)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }
  // A tab the layout no longer draws must not leave the strip with none selected.
  const current = items.some((i) => i.key === active) ? active : (items[0]?.key ?? '')
  return (
    <div ref={root} className="-my-1 flex min-w-0 grow basis-40 overflow-x-auto py-1">
      <Tabs value={current} onValueChange={(v) => go(String(v))}>
        <TabsList aria-label={tr('ticketPage.sections')} className="w-max">
          {items.map((s) => (
            <TabsTrigger
              key={s.key}
              value={s.key}
              className="after:hidden"
              // A tab clicked again is already the selected one, so its value does not change: it
              // still jumps to its section rather than doing nothing.
              onClick={s.key === current ? () => go(s.key) : undefined}
            >
              {s.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
    </div>
  )
}

/** A text with "7 min ago" in it: it counts each minute by itself, while the card around it is not drawn again. */
function Counting({ children }: { children: () => ReactNode }) {
  useNow(60_000)
  return children()
}

/**
 * The ticket's summary, on top of Main: what the change does and where it stands, written by the agents
 * and rewritten as the work moves on: "updated <when>: <what changed>" (the exact time on hover), its
 * earlier versions behind history, each as it was written. Until one is written, the newest agent
 * progress post stands in for it.
 */
const SummaryCard = memo(function SummaryCard({ t }: { t: TicketFull }) {
  const { t: tr } = useTranslation()
  const s = t.summary!
  const [history, setHistory] = useEntryFlag(`summary.history.${t.id}`)
  // Every version's replies, from the feed (the versions are its posts).
  const replies = (postId: number) => t.updates.find((u) => u.id === postId)?.thread.count ?? 0
  // A link to an earlier version, or to a reply under one, opens the history, once per link.
  const anchor = useContext(ShownAnchor)
  const anchored = anchorId(anchor?.holder ?? anchor?.target, 'post')
  const older =
    anchored !== null && anchored !== s.postId && t.updates.some((u) => u.id === anchored && u.summary)
  useEffect(() => {
    if (older) setHistory(true)
  }, [older, anchor?.hash])
  const { data } = useQuery({
    queryKey: ['ticket', String(t.id), 'summary', s.postId],
    queryFn: () => get<SummaryHistory>(`/api/tickets/${t.id}/summary`),
    enabled: history,
  })
  const earlier = data?.versions.filter((v) => v.postId !== s.postId) ?? []
  const when = s.fallback
    ? 'ticketPage.summaryPosted'
    : s.versions > 1
      ? 'ticketPage.summaryUpdated'
      : 'ticketPage.summaryWritten'
  return (
    // A link to the summary's post (#post-<id>) lands here, below the stuck header. Not the stand-in's:
    // that post is in the feed too (in Agents, with its replies), and a link to it opens that tab, which
    // would take this card away from under the mark, so the id stays with the post.
    <article
      id={s.fallback ? undefined : `post-${s.postId}`}
      aria-label={tr('ticketPage.summary')}
      className="relative mb-4 scroll-mt-[calc(var(--ticket-header,4rem)+1rem)] rounded-lg border border-primary/30 bg-primary/5 p-3"
    >
      {/* pr-9 keeps the header's line clear of the history button, floating in the card's top-right. */}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 pr-9 text-xs text-muted-foreground">
        <h3 className="inline-flex items-center gap-1.5 text-sm font-medium text-foreground">
          <ScrollText className="size-4" /> {tr('ticketPage.summary')}
        </h3>
        <Actor name={s.by} via={s.via} className="text-foreground" />
        <Tip content={stamp(s.at)}>
          <span className="min-w-0 break-words">
            <Counting>{() => tr(when, { when: ago(s.at) })}</Counting>
            {s.change && `: ${s.change}`}
          </span>
        </Tip>
        {s.versions > 1 && (
          <Tip content={tr('ticketPage.history', { count: s.versions - 1 })}>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="absolute top-2 right-2 text-muted-foreground"
              aria-expanded={history}
              aria-label={tr('ticketPage.history', { count: s.versions - 1 })}
              onClick={() => setHistory(!history)}
            >
              <History />
            </Button>
          </Tip>
        )}
      </div>
      {s.fallback && <p className="mt-1 text-xs text-muted-foreground">{tr('ticketPage.noSummary')}</p>}
      <Markdown className="mt-2">{s.body}</Markdown>
      <Attachments items={s.attachments} />
      {/* The stand-in's replies are under the post itself, in Agents. */}
      {/* Keyed by version: a rewrite swaps in a new post, and a draft or a reply-to begun under the
          old one must not go to the new one. */}
      {!s.fallback && <SummaryReplies key={s.postId} postId={s.postId} count={replies(s.postId)} />}
      {history && (
        <ol aria-label={tr('ticketPage.earlierVersions')} className="mt-3 space-y-3 border-t pt-3">
          {!data && (
            <li>
              <DelayedLoading label={tr('loading.earlierVersions')}>
                <SkeletonText lines={2} />
              </DelayedLoading>
            </li>
          )}
          {earlier.map((v) => (
            <li
              key={v.postId}
              id={`post-${v.postId}`}
              className="min-w-0 scroll-mt-[calc(var(--ticket-header,4rem)+1rem)] rounded-md border bg-background p-3"
            >
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                <Actor name={v.by} via={v.via} className="text-foreground" />
                <Tip content={stamp(v.at)}>
                  <span className="min-w-0 break-words">
                    <Counting>{() => ago(v.at)}</Counting>: {v.change || tr('ticketPage.firstVersion')}
                  </span>
                </Tip>
              </div>
              <Markdown className="mt-2">{v.body}</Markdown>
              <Attachments items={v.attachments} />
              <SummaryReplies postId={v.postId} count={replies(v.postId)} />
            </li>
          ))}
        </ol>
      )}
    </article>
  )
})

/**
 * The replies under a version of the summary, as under any post: the toggle with their count, then
 * the thread and its Reply box. Each reply stays with the version it was written under. A link to one
 * of them (#post-<id>-reply-<id>) opens the thread, once per link.
 */
function SummaryReplies({ postId, count }: { postId: number; count: number }) {
  const { t: tr } = useTranslation()
  const [open, setOpen] = useState(false)
  const anchor = useContext(ShownAnchor)
  const opensFor = anchor?.holder === `post-${postId}` ? anchor.hash : null
  useEffect(() => {
    if (opensFor) setOpen(true)
  }, [opensFor])
  const label = tr('ticketPage.replies', { count })
  return (
    <>
      <div
        role="group"
        aria-label={tr('ticketPage.summaryActions')}
        className="mt-2 flex items-center gap-0.5"
      >
        <ActionButton
          label={open ? tr('ticketPage.hideRepliesLabel') : count ? label : tr('ticketPage.replyLabel')}
          tip={
            open
              ? tr('ticketPage.hideReplies')
              : count
                ? tr('ticketPage.showReplies', { replies: label })
                : tr('ticketPage.replySummary')
          }
          size={count && !open ? 'xs' : 'icon-xs'}
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          <MessageSquare />
          {!open && count > 0 && count}
        </ActionButton>
      </div>
      {open && (
        <div className="mt-3 min-w-0 border-t pt-3">
          <Thread parentType="update" parentId={postId} compact />
        </div>
      )}
    </>
  )
}

/**
 * The minutes a Timeline has been open. Its rows are its caller's elements, which its own re-render
 * leaves alone: each row reads this so it re-renders, and its "5 minutes ago" counts, as it changes.
 */
const TimelineMinute = createContext(0)

/** A rail down the left of its rows; moves them on every minute so "5 minutes ago" keeps counting. */
function Timeline({
  order,
  children,
}: {
  /** The rows' ids in order: the rows arrive one after the other the first time, and travel when it changes. */
  order: string
  children: ReactNode
}) {
  const list = useRef<HTMLOListElement>(null)
  const stagger = useStagger(list)
  useFlip(list, order)
  const [minute, tick] = useState(0)
  useEffect(() => {
    const id = setInterval(() => tick((n) => n + 1), 60_000)
    return () => clearInterval(id)
  }, [])
  return (
    <TimelineMinute value={minute}>
      <ol ref={list} data-motion-stagger={stagger || undefined}>
        {children}
      </ol>
    </TimelineMinute>
  )
}

/**
 * One row of a Timeline: how long ago on the left (the exact time on hover), a dot on the rail. The
 * two lines run top to bottom down the rail from beside the dot, so the post keeps the width; a long
 * one makes its row taller rather than spill into the next. Their column is as wide as the two lines,
 * 2.25rem at least: wider when a browser's minimum font size makes them bigger than the rem sizes. Its
 * padding is pt/pb: py pads the block axis, which runs sideways in vertical text.
 */
function TimelineRow({
  flip,
  at,
  dot = 'bg-muted-foreground/60',
  row,
  children,
}: {
  /** The row's id, for its Timeline to move it when the order changes. */
  flip: number | string
  at: string
  dot?: string
  /** The name its height is remembered under (GrowingList). */
  row?: string
  children: ReactNode
}) {
  useContext(TimelineMinute)
  const today = new Date(at).toDateString() === new Date().toDateString()
  return (
    <li
      ref={row ? keepHeight : undefined}
      data-row={row}
      data-flip={flip}
      className="group grid grid-cols-[minmax(2.25rem,max-content)_1.25rem_minmax(0,1fr)] sm:grid-cols-[minmax(2.25rem,max-content)_1.5rem_minmax(0,1fr)]"
    >
      <Tip content={stamp(at)}>
        <time
          dateTime={at}
          suppressHydrationWarning
          className="pt-3 pb-3 text-xs whitespace-nowrap text-muted-foreground [writing-mode:vertical-rl]"
        >
          {agoLong(at)}
          <span className="block text-[11px] opacity-70" suppressHydrationWarning>
            {today
              ? clock(at)
              : dateText(at, {
                  month: 'short',
                  day: 'numeric',
                  hour: '2-digit',
                  minute: '2-digit',
                })}
          </span>
        </time>
      </Tip>
      <div className="relative">
        <span className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-border group-first:top-4 group-last:bottom-auto group-last:h-4" />
        <span
          className={cn(
            'absolute top-3.5 left-1/2 size-2.5 -translate-x-1/2 rounded-full border-2 border-background ring-1 ring-border',
            dot,
          )}
        />
      </div>
      <div className="min-w-0 pb-3">{children}</div>
    </li>
  )
}

/**
 * One post: who, progress or not, the text and files, then its actions as icons, and its replies behind
 * the first of them, opening right under the row.
 */
function PostCard({ u, projectId, onChange }: { u: UpdateRow; projectId: string; onChange: () => void }) {
  const { t: tr } = useTranslation()
  const [thread, setThread] = useEntryFlag(`post.thread.${u.id}`)
  const [editing, setEditing] = useState(false)
  const onError = (err: unknown) => toast.error(errorMessage(err))
  const edit = useMutation({
    mutationFn: (p: { body?: string; progress?: boolean }) => patch(`/api/updates/${u.id}`, p),
    onSuccess: () => {
      setEditing(false)
      onChange()
    },
    onError,
  })
  const remove = useMutation({ mutationFn: () => del(`/api/updates/${u.id}`), onSuccess: onChange, onError })
  // A link to one of its replies (#post-<id>-reply-<id>) opens the thread, once per link.
  const anchor = useContext(ShownAnchor)
  const opensFor = anchor?.holder === `post-${u.id}` ? anchor.hash : null
  useEffect(() => {
    if (opensFor) setThread(true)
  }, [opensFor])
  const replies = u.thread.count
  const count = tr('ticketPage.replies', { count: replies })
  return (
    // A link lands on it as #post-<id>, below the stuck header.
    <article
      id={`post-${u.id}`}
      className={cn(
        'scroll-mt-[calc(var(--ticket-header,4rem)+1rem)] rounded-lg border',
        !u.progress && 'bg-muted/30',
        u.decision && !u.decidedAt && 'border-amber-500/60 bg-amber-500/5',
      )}
    >
      {/* The post without its thread: hovering it shows its actions, hovering one of its replies does not. */}
      <div className="group/post p-3">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <Actor name={u.author} via={u.via} className="text-foreground" />
          {u.summary ? (
            <Tip content={tr('ticketPage.laneSummaryTip')}>
              <span className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium">
                <ScrollText className="size-3" /> {tr('ticketPage.summaryChip')}
              </span>
            </Tip>
          ) : (
            u.progress && (
              <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium">
                {tr('ticketPage.progress')}
              </span>
            )
          )}
          {u.lane && (
            <Link
              to="/projects/$id/features/$ticketId"
              params={{ id: projectId, ticketId: String(u.lane.id) }}
              className="inline-flex min-w-0 items-center gap-1 rounded bg-muted px-1.5 py-0.5 hover:text-foreground"
            >
              <Layers className="size-3 shrink-0" /> <span className="max-w-48 truncate">{u.lane.title}</span>
            </Link>
          )}
          <Edited at={u.editedAt} />
        </div>
        {editing ? (
          <EditBox
            value={u.body}
            pending={edit.isPending}
            onSave={(body) => edit.mutate({ body })}
            onCancel={() => setEditing(false)}
          />
        ) : (
          <Markdown className="mt-2">{u.body}</Markdown>
        )}
        {u.decision && <DecisionCard u={u} onChange={onChange} />}
        <Attachments items={u.attachments} />
        <div
          role="group"
          aria-label={tr('ticketPage.postActions')}
          className="mt-2 flex items-center gap-0.5"
        >
          <ActionButton
            label={thread ? tr('ticketPage.hideRepliesLabel') : replies ? count : tr('ticketPage.replyLabel')}
            tip={
              thread
                ? tr('ticketPage.hideReplies')
                : replies
                  ? tr('ticketPage.showReplies', { replies: count })
                  : tr('thread.reply')
            }
            size={replies && !thread ? 'xs' : 'icon-xs'}
            aria-expanded={thread}
            onClick={() => setThread(!thread)}
          >
            <MessageSquare />
            {!thread && replies > 0 && replies}
          </ActionButton>
          {!u.lane && (
            <PostActions
              what="this post"
              group="post"
              onEdit={() => setEditing(true)}
              onDelete={() => remove.mutate()}
            >
              <ActionButton
                label={u.progress ? tr('ticketPage.notProgressLabel') : tr('ticketPage.markProgressLabel')}
                tip={u.progress ? tr('ticketPage.notProgressTip') : tr('ticketPage.markProgressTip')}
                onClick={() => edit.mutate({ progress: !u.progress })}
              >
                {u.progress ? <FlagOff /> : <Flag />}
              </ActionButton>
            </PostActions>
          )}
        </div>
      </div>
      {thread && (
        <div className="mx-3 mb-3 border-t pt-3">
          <Thread parentType="update" parentId={u.id} compact />
        </div>
      )}
    </article>
  )
}

/**
 * A decision an agent asked the human to make: its options as choices, one maybe recommended. Picking
 * one (and an optional note) answers it; once decided the choice stays marked and can be changed. An
 * answer the orchestrator relayed from the chat shows the words the human said there, as they were.
 */
/** What answering a card returns that the card reads: an archive request's result, null on any other card. */
type DecideResult = {
  archive: { archived: number[]; already: number[]; skipped: { id: number; why: string }[] } | null
}

function DecisionCard({ u, onChange }: { u: UpdateRow; onChange: () => void }) {
  const { t: tr } = useTranslation()
  const options = u.decision!
  const decided = u.decidedOption !== null && u.decidedAt !== null
  // Relayed: the words are the human's, and no one on the board picked the option (decidedBy is '').
  const relayed = decided && u.relayedBy !== ''
  const [changing, setChanging] = useState(false)
  const [picked, setPicked] = useState<number | null>(null)
  const [note, setNote] = useState('')
  const optionRefs = useRef<(HTMLDivElement | null)[]>([])
  const choosing = !decided || changing
  const decide = useMutation({
    mutationFn: () => put<DecideResult>(`/api/updates/${u.id}/decision`, { option: picked, note }),
    onSuccess: (res) => {
      setChanging(false)
      setPicked(null)
      setNote('')
      onChange()
      // An agent's archive request answered Archive: what came off the board, and what could not. Those
      // archived already are as asked: the reply under the card lists them, no toast.
      const ids = (list: number[]) => list.map((id) => `#${id}`).join(', ')
      if (res.archive?.archived.length)
        toast.success(tr('ticketPage.decisionArchived', { ids: ids(res.archive.archived) }))
      if (res.archive?.skipped.length)
        toast.error(tr('ticketPage.notArchived', { why: res.archive.skipped.map((s) => s.why).join('; ') }))
    },
    onError: (err) => toast.error(errorMessage(err)),
  })
  return (
    <div className="mt-3 space-y-2" role="group" aria-label={tr('ticketPage.decision')}>
      <div className="flex items-center gap-2 text-xs">
        <Scale className="size-3.5 text-amber-600 dark:text-amber-400" />
        {decided && !changing ? (
          <span className="text-muted-foreground">
            {relayed ? (
              <>
                {tr('ticketPage.decidedInChat')}{' '}
                <Tip content={tr('ticketPage.relayedTip')}>
                  <span className="cursor-help underline decoration-dotted underline-offset-2">
                    {tr('ticketPage.relayed')}
                  </span>
                </Tip>{' '}
                <Counting>
                  {() => (
                    <Trans
                      i18nKey="ticketPage.relayedBy"
                      values={{ when: ago(u.decidedAt!) }}
                      components={{ actor: <Actor name={u.relayedBy} /> }}
                    />
                  )}
                </Counting>{' '}
              </>
            ) : (
              <>
                <Counting>
                  {() => (
                    <Trans
                      i18nKey="ticketPage.decidedBy"
                      values={{ when: ago(u.decidedAt!) }}
                      components={{ actor: <Actor name={u.decidedBy} /> }}
                    />
                  )}
                </Counting>{' '}
              </>
            )}
            <button
              type="button"
              className="underline hover:text-foreground"
              onClick={() => setChanging(true)}
            >
              {tr('ticketPage.change')}
            </button>
          </span>
        ) : (
          <span className="font-medium text-amber-700 dark:text-amber-400">
            {tr('ticketPage.decisionNeededHere')}
          </span>
        )}
      </div>
      <ul className="grid gap-2 sm:grid-cols-2">
        {options.map((o, i) => {
          const chosen = decided && u.decidedOption === i
          const selected = choosing ? picked === i : chosen
          return (
            <li key={i}>
              <div
                role="radio"
                aria-checked={selected}
                aria-disabled={!choosing || undefined}
                ref={(el) => {
                  optionRefs.current[i] = el
                }}
                tabIndex={
                  choosing ? (picked === null ? (i === 0 ? 0 : -1) : picked === i ? 0 : -1) : undefined
                }
                onClick={(e) => {
                  if (!choosing || (e.target instanceof Element && e.target.closest('a'))) return
                  setPicked(i)
                }}
                onKeyDown={(e) => {
                  if (!choosing || e.target !== e.currentTarget) return
                  if (e.key === ' ' || e.key === 'Enter') {
                    e.preventDefault()
                    setPicked(i)
                    return
                  }
                  const to =
                    e.key === 'ArrowRight' || e.key === 'ArrowDown'
                      ? (i + 1) % options.length
                      : e.key === 'ArrowLeft' || e.key === 'ArrowUp'
                        ? (i - 1 + options.length) % options.length
                        : e.key === 'Home'
                          ? 0
                          : e.key === 'End'
                            ? options.length - 1
                            : null
                  if (to === null) return
                  e.preventDefault()
                  setPicked(to)
                  optionRefs.current[to]?.focus()
                }}
                className={cn(
                  'flex h-full w-full flex-col items-start gap-1 rounded-md border p-3 text-left text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  choosing ? 'cursor-pointer hover:border-foreground/40' : 'cursor-default',
                  selected && 'border-primary ring-2 ring-primary/30',
                  !choosing && !chosen && 'opacity-50',
                )}
              >
                <span className="flex w-full items-center gap-2 font-medium">
                  {chosen && !choosing && <Check className="size-4 text-primary" />}
                  <Markdown inline>{o.label}</Markdown>
                  {o.recommended && (
                    <span className="ml-auto rounded bg-muted px-1.5 py-0.5 text-[11px] font-normal text-muted-foreground">
                      {tr('ticketPage.recommended')}
                    </span>
                  )}
                </span>
                {o.detail && (
                  <span className="text-xs break-words text-muted-foreground">
                    <Markdown inline>{o.detail}</Markdown>
                  </span>
                )}
              </div>
            </li>
          )
        })}
      </ul>
      {relayed && !changing && (
        <div className="flex flex-wrap items-baseline gap-x-1 text-sm">
          <span className="text-xs text-muted-foreground">{tr('ticketPage.saidInChat')}</span>
          <Markdown className="min-w-0 flex-1 [overflow-wrap:anywhere] [&_p]:my-0">{`“${u.relayedText}”`}</Markdown>
        </div>
      )}
      {choosing && (
        <div className="flex flex-wrap items-center gap-2">
          <Input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={tr('ticketPage.agentNotePlaceholder')}
            aria-label={tr('ticketPage.agentNote')}
            className="h-8 min-w-48 flex-1 text-sm"
          />
          {changing && (
            <Button type="button" variant="ghost" size="sm" onClick={() => setChanging(false)}>
              {tr('ticketBoard.cancel')}
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            disabled={picked === null || decide.isPending}
            onClick={() => decide.mutate()}
          >
            {decide.isPending ? tr('postTools.saving') : tr('ticketPage.decide')}
          </Button>
        </div>
      )}
    </div>
  )
}

/** Where a branch's head is: its last commit, how far from the base, how far it has gone. */
function Info({ info }: { info: TicketGit['info'] }) {
  const { t: tr } = useTranslation()
  return info.exists ? (
    <div className="text-xs text-muted-foreground">
      <span className="font-mono">{shortSha(info.sha!)}</span> {info.subject}
      <div>
        {info.ahead != null && <>{tr('ticketPage.vsBase', { ahead: info.ahead, behind: info.behind })} </>}
        {ago(info.authoredAt)}
      </div>
      {info.reach && <ReachBadge reach={info.reach} className="mt-1" />}
    </div>
  ) : (
    <div className="text-xs text-muted-foreground">{tr('ticketPage.branchNotInCheckout')}</div>
  )
}

/** A PR of the ticket's: its link, where it is in the queue, its latest review. */
function PrLine({ pr }: { pr: NonNullable<TicketFull['pr']> }) {
  const { t: tr } = useTranslation()
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
      {pr.url ? (
        <a
          href={pr.url}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 font-medium hover:underline"
        >
          {tr('reviewResult.pr', { number: pr.number })}{' '}
          <ExternalLink className="size-3 text-muted-foreground" />
        </a>
      ) : (
        <span className="font-medium">{tr('reviewResult.pr', { number: pr.number })}</span>
      )}
      {pr.queue && <span className="text-muted-foreground">{tr(`prQueue.tabs.${pr.queue.status}`)}</span>}
      {pr.latestReview && (
        <ReviewResultButton
          resultId={pr.latestReview.id}
          className={`rounded bg-muted px-1 hover:underline ${pr.latestReview.fresh === false ? 'opacity-60' : ''}`}
          tip={pr.latestReview.fresh === false ? tr('ticketPage.reviewOlder') : tr('ticketPage.latestReview')}
        >
          {pr.latestReview.verdict}
        </ReviewResultButton>
      )}
    </div>
  )
}

/** The ticket's branch: its git state and its PR; one panel per repo when it spans several. */
function BranchPanel({ t, git, gitFailed }: { t: TicketFull; git?: TicketGit; gitFailed?: boolean }) {
  const { t: tr } = useTranslation()
  if ((git?.repos.length ?? 0) > 1)
    return (
      <>
        {git!.repos.map((r) => (
          <section
            key={r.repo.id}
            className="rounded-lg border p-3"
            aria-label={tr('ticketPage.branchIn', { name: r.repo.name })}
          >
            <h2 className="mb-2 flex items-center gap-1.5 text-sm font-medium">
              {tr('ticketPage.branch')}
              <span className="ml-auto font-mono text-xs font-normal text-muted-foreground">
                {r.repo.name}
              </span>
            </h2>
            {r.branch ? (
              <>
                <div className="inline-flex items-center gap-1 font-mono text-sm">
                  <GitBranch className="size-3.5" /> {r.branch}
                </div>
                <div className="text-xs text-muted-foreground">
                  {tr('ticketPage.base', { name: r.baseBranch })}
                </div>
                <div className="flex min-w-0 items-center gap-1">
                  <PushBadge push={r.info.push} />
                  {r.primary && <RefreshPush projectId={t.projectId} className="-my-1" />}
                </div>
                <Info info={r.info} />
              </>
            ) : (
              <p className="text-xs text-muted-foreground">{tr('ticketPage.noBranch')}</p>
            )}
            {r.pr && <PrLine pr={r.pr} />}
            {r.pr?.queue?.open && <PrState pr={r.pr.queue} className="mt-1.5" />}
          </section>
        ))}
      </>
    )
  return (
    <section className="rounded-lg border p-3">
      <h2 className="mb-2 flex items-center text-sm font-medium">
        {tr('ticketPage.branch')}
        {git?.repo && (
          <span className="ml-auto font-mono text-xs font-normal text-muted-foreground">{git.repo.name}</span>
        )}
      </h2>
      {t.branch ? (
        <>
          <div className="inline-flex items-center gap-1 font-mono text-sm">
            <GitBranch className="size-3.5" /> {t.branch}
          </div>
          <div className="text-xs text-muted-foreground">{tr('ticketPage.base', { name: t.baseBranch })}</div>
          {git?.repo && (
            <div className="flex min-w-0 items-center gap-1">
              <PushBadge push={git.info.push} />
              <RefreshPush projectId={t.projectId} className="-my-1" />
            </div>
          )}
          {git && <Info info={git.info} />}
          {!git && !gitFailed && (
            <DelayedLoading label={tr('loading.branchState')} className="mt-1">
              <SkeletonText lines={2} />
            </DelayedLoading>
          )}
        </>
      ) : (
        <p className="text-xs text-muted-foreground">{tr('ticketPage.noBranch')}</p>
      )}
      {t.pr && <PrLine pr={t.pr} />}
      {t.pr?.queue?.open && <PrState pr={t.pr.queue} className="mt-1.5" />}
    </section>
  )
}

/** The worktrees, sub-branches and sandboxes opened for the ticket and its lanes. */
function WorkspacesPanel({
  t,
  git,
  gitFailed,
  onChange,
}: {
  t: TicketFull
  git?: TicketGit
  gitFailed?: boolean
  onChange: () => void
}) {
  const { t: tr } = useTranslation()
  const remove = useMutation({
    mutationFn: (id: number) => del(`/api/workspaces/${id}`),
    onSuccess: onChange,
    onError: (err: unknown) => toast.error(errorMessage(err)),
  })
  return (
    <section className="rounded-lg border p-3">
      <h2 className="mb-2 text-sm font-medium">{tr('ticketPage.workspaces')}</h2>
      {!git && !gitFailed && (
        <DelayedLoading label={tr('loading.workspaces')} className="mb-2">
          <SkeletonText lines={1} />
        </DelayedLoading>
      )}
      <p className="mb-2 text-xs text-muted-foreground">
        {tr(t.lanes.length > 0 ? 'ticketPage.workspacesDescLanes' : 'ticketPage.workspacesDesc')}
      </p>
      <ul className="space-y-2">
        {(git?.workspaces ?? t.workspaces.map((w) => ({ ...w, info: null, worktree: null, lane: null }))).map(
          (w) => (
            <li key={w.id} className="group text-sm">
              <div className="flex items-center gap-2">
                <span className="font-medium">{w.name}</span>
                {w.agent && <Badge variant="secondary">{w.agent}</Badge>}
                {(git?.repos.length ?? 0) > 1 && 'repo' in w && w.repo && (
                  <span className="font-mono text-[11px] text-muted-foreground">{w.repo.name}</span>
                )}
                <Tip content={tr('ticketPage.removeTask')}>
                  <button
                    type="button"
                    className="ml-auto opacity-0 group-hover:opacity-100"
                    onClick={() => remove.mutate(w.id)}
                    aria-label={tr('ticketPage.removeTask')}
                  >
                    <X className="size-3.5 text-muted-foreground" />
                  </button>
                </Tip>
              </div>
              {w.lane && (
                <Link
                  to="/projects/$id/features/$ticketId"
                  params={{ id: String(t.projectId), ticketId: String(w.lane.id) }}
                  className="mt-0.5 inline-flex max-w-full items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground hover:text-foreground"
                >
                  <Layers className="size-3 shrink-0" /> <span className="truncate">{w.lane.title}</span>
                </Link>
              )}
              {w.branch && (
                <div className="flex min-w-0 items-center gap-1.5 font-mono text-xs">
                  {w.info && <PushDot push={w.info.push} />}
                  <span className="truncate">{w.branch}</span>
                </div>
              )}
              {w.info && <Info info={w.info} />}
              {w.worktree && (
                <Tip content={w.worktree.path}>
                  <div className="truncate font-mono text-[11px] text-muted-foreground">
                    {w.worktree.path}
                  </div>
                </Tip>
              )}
            </li>
          ),
        )}
      </ul>
      {t.workspaces.length === 0 && !git?.workspaces.length && (
        <p className="text-xs text-muted-foreground">{tr('ticketPage.noneYet')}</p>
      )}
    </section>
  )
}
