import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, redirect } from '@tanstack/react-router'
import { cn } from 'cn'
import {
  Archive,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleDot,
  Columns3,
  FunnelX,
  List,
  Loader2,
  Search,
  Tags,
  X,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { z } from 'zod'

import { Empty, NothingFound } from '#/components/Empty'
import { FilterCount } from '#/components/FilterCount'
import { LoadFailed } from '#/components/LoadProblem'
import { DelayedLoading } from '#/components/Loading'
import { NewTicket } from '#/components/NewTicket'
import { toastRefusal } from '#/components/Needs'
import { PAGE_TITLE } from '#/components/PageTitle'
import { ScopeErrors } from '#/components/Scope'
import { tagTextClass } from '#/components/Tag'
import { WORK_STATE_ICON } from '#/components/WorkStatus'
import { ArchivedList, type Placement, StageScroll, TicketBoard, TicketList } from '#/components/TicketBoard'
import { SendBackDialog } from '#/components/SendBackDialog'
import { Button } from '#/components/ui/button'
import { Checkbox } from '#/components/ui/checkbox'
import { Input } from '#/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '#/components/ui/popover'
import {
  Combobox,
  ComboboxContent,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxScroller,
  ComboboxTrigger,
  ComboboxValue,
  comboboxTriggerClass,
} from '#/components/ui/combobox'
import { Tabs, TabsList, TabsTrigger } from '#/components/ui/tabs'
import { Skeleton } from '#/components/ui/skeleton'
import { Tip } from '#/components/ui/tooltip'
import { errorMessage, get, patch, post, type ProjectError, type TicketRow } from '#/lib/api'
import { composing } from '#/lib/composing'
import type { SendBackReason } from '#/lib/constants'
import { rowWorkLine } from '#/lib/activityTimeline'
import { type Listing, headOf, isCombined, itemsOf, withItems } from '#/lib/combined'
import { usePageArrive } from '#/lib/motion'
import { useProject } from '#/lib/project'
import { useProjectFrame } from '#/lib/projectFrame'
import { boardLabel } from '#/lib/kindWords'
import { type MergedColumn, columnOf, placeInMerged, withMergedPlacement } from '#/lib/scopeStages'
import { type ScopeView, useScopeView } from '#/lib/scopeView'
import {
  forget,
  recallJson,
  remember,
  rememberJson,
  useRestoreOnArrival,
  useRestoreRemembered,
} from '#/lib/remembered'
import { type Beside, isSendBackMove, positionBy, stageColumn } from '#/lib/stages'
import { MAX_TAG_LENGTH, matchTags, tagChoices } from '#/lib/tags'
import { type TicketsScope, keepSearchRows, ticketsKey, ticketsQuery } from '#/lib/tickets'
import { useHydrated } from '#/lib/useHydrated'
import {
  WORK_LINE_STATES,
  workStateName,
  type WorkLineState,
  parseWorkStates,
  stateMatches,
} from '#/lib/workStatus'
import { useDelayedFlag } from '#/lib/useDelayedFlag'

const VIEWS = ['board', 'list', 'archived'] as const
type View = (typeof VIEWS)[number]

// The tag and the states the project's page last had, per project, for a visit whose URL names neither. The
// search is not kept: it is transient, and Reset clears it with the rest.
const filtersKey = (projectId: string) => `features.filters.${projectId}`
const SAVED_FILTERS = z.object({ tag: z.string().optional(), state: z.string().optional() })
function savedFilters(raw: unknown) {
  const saved = SAVED_FILTERS.safeParse(raw)
  if (!saved.success || (!saved.data.tag && !saved.data.state)) return undefined
  return { tag: saved.data.tag ?? '', state: saved.data.state ?? '' }
}
/** Remembers the tag and the states of the project's page as they now are; none left, nothing is kept. */
function keepFilters(projectId: string, tag: string, state: string) {
  if (tag || state) rememberJson(filtersKey(projectId), { tag, state })
  else forget(filtersKey(projectId))
}

// ?view= is the view picked (none: the one this browser remembers, else board). ?q= searches the List
// and the Archived tickets; the Board shows them all. A query that reads as a number (`?q=84`) comes in
// as one. ?tag= keeps the Board and the List to the tickets carrying that tag, in any casing. ?state= keeps
// them to the tickets whose work-state line is one of the states listed (comma-separated); none, every one.
export const Route = createFileRoute('/projects/$id/features/')({
  component: Features,
  validateSearch: z.object({
    view: z.enum(VIEWS).optional().catch(undefined),
    q: z.union([z.string(), z.number()]).transform(String).optional().catch(undefined),
    tag: z.union([z.string(), z.number()]).transform(String).optional().catch(undefined),
    state: z.string().optional().catch(undefined),
  }),
  // A visit whose URL names no tag and no state takes the ones this project last had, before the page draws:
  // the first list drawn is the filtered one. Replaced, so Back does not return to the plain address. The
  // server has no storage: it draws the plain address, and the browser's own visit corrects it.
  beforeLoad: ({ params, search }) => {
    if (typeof window === 'undefined' || search.tag || search.state) return
    const saved = recallJson(filtersKey(params.id), savedFilters)
    if (saved)
      throw redirect({
        to: '/projects/$id/features',
        params,
        search: (s) => ({ ...s, tag: saved.tag || undefined, state: saved.state || undefined }),
        replace: true,
      })
  },
})

// The last of board and list picked is remembered in this browser, for a visit whose URL names none
// (the archive is a visit, not a view to come back to).
const VIEW_KEY = 'features.view'
const REMEMBERED_VIEWS = ['board', 'list'] as const
/** Every project's page has one view between them; the page of several projects has its own. */
const viewKey = (id: string) => (isCombined(id) ? `${VIEW_KEY}.${id}` : VIEW_KEY)

function Features() {
  const { t } = useTranslation()
  const { id } = Route.useParams()
  const { view: picked, q = '', tag = '', state = '' } = Route.useSearch()
  const navigate = Route.useNavigate()
  const qc = useQueryClient()
  // The tabs and the page both follow the URL, so the server's render and the browser's agree.
  const view = picked ?? 'board'
  const showView = (v: View) => navigate({ search: (s) => ({ ...s, view: v }), replace: true })
  useRestoreRemembered(viewKey(id), picked, REMEMBERED_VIEWS, showView)
  const pickView = (v: View) => {
    showView(v)
    if (v !== 'archived') remember(viewKey(id), v)
  }
  // The board's list. Both lists sit under `ticketsKey(id)`, so whatever refreshes the board
  // refreshes the archive and its count too.
  const key = ticketsKey(id, 'root')
  const scoped = useScopeView(id)
  // A page of several projects reads the one list it shows; one project's has its archive at hand too.
  const {
    data,
    isLoading: listLoading,
    error,
  } = useQuery({
    ...ticketsQuery(id, 'root'),
    enabled: !scoped.combined || view !== 'archived',
    refetchInterval: 10_000,
  })
  // The columns of several projects come with the project list.
  const isLoading = listLoading || (scoped.combined && !scoped.ready)
  // The board's columns scroller: the header's stage buttons step it.
  const boardScroller = useRef<HTMLDivElement>(null)
  const {
    data: archived,
    isLoading: archiveLoading,
    error: archiveError,
  } = useQuery({
    ...ticketsQuery(id, 'archived'),
    enabled: !scoped.combined || (view === 'archived' && !q.trim()),
    refetchInterval: 30_000,
  })
  const archiveAll = useMutation({
    // The tickets the board shows under its filters: the ones the dialog counted, and only those.
    mutationFn: ({ column, tickets }: { column: MergedColumn; tickets: TicketRow[] }) => {
      const parts = column.stages.flatMap(({ projectId, key: status }) => {
        const ids = tickets.filter((t) => t.projectId === projectId).map((t) => t.id)
        return ids.length ? [{ projectId, status, ids }] : []
      })
      const [only] = parts
      return post<{ ids: number[]; errors?: ProjectError[] }>(
        `/api/projects/${id}/tickets/archive`,
        scoped.combined ? { parts } : { status: only!.status, ids: only!.ids },
      )
    },
    onSuccess: (res) => {
      if (res.ids.length) toast.success(t('ticketList.archivedToast', { count: res.ids.length }))
      for (const e of res.errors ?? []) toast.error(t('scope.failed', { project: e.project, error: e.error }))
    },
    onError: (err) => toast.error(errorMessage(err)),
    onSettled: () => qc.invalidateQueries({ queryKey: ticketsKey(id) }),
  })
  const restore = useMutation({
    mutationFn: (ticketId: number) => post(`/api/tickets/${ticketId}/restore`),
    onSuccess: (_d, ticketId) => {
      toast.success(t('ticketList.restoredToast', { id: ticketId }))
      qc.invalidateQueries({ queryKey: ['ticket', String(ticketId)] })
    },
    onError: (err) => toast.error(errorMessage(err)),
    onSettled: () => qc.invalidateQueries({ queryKey: ticketsKey(id) }),
  })
  // Moves and placements on the board are saved one at a time, in the order they were made: each
  // placement's position is worked out on the order the ones before it left.
  const boardScope = { id: `board-${id}` }
  // Shown at once, before the server has it: the cached list with this change in it.
  const draw = async (change: (rows: TicketRow[]) => TicketRow[]) => {
    await qc.cancelQueries({ queryKey: key })
    const before = qc.getQueryData<Listing<TicketRow>>(key)
    qc.setQueryData<Listing<TicketRow>>(key, (list) => withItems(list, change))
    return { before }
  }
  const moved = (v: { ticketId: number; status: string }) => (rows: TicketRow[]) =>
    rows.map((t) => (t.id === v.ticketId ? { ...t, status: v.status, rank: null } : t))
  // The card moves at once, unplaced in its new column; a failed save puts it back. A move to done
  // refused for a need not merged yet offers to make it anyway.
  const move = useMutation({
    scope: boardScope,
    mutationFn: (v: { ticketId: number; status: string; force?: boolean }) =>
      patch(`/api/tickets/${v.ticketId}`, { status: v.status, force: v.force }),
    onMutate: (v) => draw(moved(v)),
    onError: (err, v, ctx) => {
      qc.setQueryData(key, ctx?.before)
      toastRefusal(err, () => move.mutate({ ...v, force: true }))
    },
    onSettled: (_d, _e, v) => {
      qc.invalidateQueries({ queryKey: ticketsKey(id) })
      qc.invalidateQueries({ queryKey: ['ticket', String(v.ticketId)] })
    },
  })
  // A drag from review back to work asks why first, with the same three reasons the ticket page asks
  // for; nothing moves until one is picked.
  const [sendBack, setSendBack] = useState<{ ticketId: number; status: string } | null>(null)
  const [sendBackError, setSendBackError] = useState<string | null>(null)
  const sendBackMove = useMutation({
    scope: boardScope,
    mutationFn: (v: { ticketId: number; status: string; sendBackReason: SendBackReason }) =>
      patch(`/api/tickets/${v.ticketId}`, { status: v.status, sendBackReason: v.sendBackReason }),
    onMutate: (v) => draw(moved(v)),
    onSuccess: () => {
      setSendBack(null)
      setSendBackError(null)
    },
    // The card goes back where it was, and the dialog stays open with the error.
    onError: (err, _v, ctx) => {
      qc.setQueryData(key, ctx?.before)
      setSendBackError(errorMessage(err))
    },
    onSettled: (_d, _e, v) => {
      qc.invalidateQueries({ queryKey: ticketsKey(id) })
      qc.invalidateQueries({ queryKey: ['ticket', String(v.ticketId)] })
    },
  })
  // A card's place in its column (dragged within it): shown at once, then the list
  // is read again once the last placement in a row is saved; a failed one puts the order back. A
  // placement ranks every ticket above the moved one too, so their cached pages are read again then.
  const placing = ['place', id]
  const place = useMutation({
    mutationKey: placing,
    scope: boardScope,
    mutationFn: (v: { ticketId: number; position: number; beside?: Beside }) =>
      patch(`/api/tickets/${v.ticketId}`, { position: v.position, beside: v.beside }),
    onMutate: (v) => draw((rows) => withMergedPlacement(rows, v.ticketId, v.position)),
    onError: (err, _v, ctx) => {
      qc.setQueryData(key, ctx?.before)
      toast.error(errorMessage(err))
    },
    onSettled: () => {
      if (qc.isMutating({ mutationKey: placing }) <= 1) {
        qc.invalidateQueries({ queryKey: ticketsKey(id) })
        qc.invalidateQueries({ queryKey: ['ticket'] })
      }
    },
  })
  // Right above or below a card of its column, counted in the whole column: a filter may hide some of it.
  // The card goes with the position: this copy of the column is up to 10 s old, and the board puts the
  // ticket beside that card in the column as it is now.
  const placeBy = (ticketId: number, to: Placement) => {
    const list = qc.getQueryData<Listing<TicketRow>>(key)
    const rows = list ? itemsOf(list) : []
    const self = rows.find((t) => t.id === ticketId)
    if (scoped.combined) {
      // Among several projects' cards, the place is one among its own project's.
      const column = self && columnOf(scoped.columns, self)
      const own = column && placeInMerged(rows, column, ticketId, to.anchor, to.side)
      if (own) place.mutate({ ticketId, position: own.position, beside: own.beside ?? undefined })
      return
    }
    const position = self && positionBy(stageColumn(rows, self.status), ticketId, to.anchor, to.side)
    if (position) place.mutate({ ticketId, position, beside: { ticketId: to.anchor, side: to.side } })
  }
  // The search of the List or the Archived tickets: the server finds them, those found by name first. Both
  // cover the lanes (each row says whose lane it is): lanes are archived with their ticket.
  const searching = view === 'board' ? '' : q.trim()
  const scope: TicketsScope = view === 'archived' ? 'archivedAll' : 'all'
  const found = useQuery({
    ...ticketsQuery(id, scope, searching),
    enabled: searching !== '',
    // While the next search loads, the rows the last one found stay, if it searched the same list of
    // the same project (the page stays mounted from one project to the next).
    placeholderData: keepSearchRows(id, scope),
    refetchInterval: view === 'archived' ? 30_000 : 10_000,
  })
  // The rows kept meanwhile dim only when the answer takes a while: a quick one changes them without a blink.
  const slowSearch = useDelayedFlag(found.isPlaceholderData)
  const search = (next: string) =>
    navigate({ search: (s) => ({ ...s, q: next || undefined }), replace: true })
  // The tag picked narrows the Board and the List, searched or not; the archive shows them all.
  const tagged = (t: TicketRow) =>
    !tag || view === 'archived' || t.tags.some((x) => x.toLowerCase() === tag.toLowerCase())
  const filterTag = (next: string) => {
    navigate({ search: (s) => ({ ...s, tag: next || undefined }), replace: true })
    keepFilters(id, next, state)
  }
  // A page loaded from the server (a full load of the address) is not redirected by beforeLoad: the same
  // restore runs once the page has arrived, for that visit.
  useRestoreOnArrival(id, !tag && !state, () => {
    const saved = recallJson(filtersKey(id), savedFilters)
    if (saved)
      navigate({
        search: (s) => ({ ...s, tag: saved.tag || undefined, state: saved.state || undefined }),
        replace: true,
      })
  })
  // A tag no live ticket carries, and the project does not offer, is dropped quietly once the list has
  // loaded: it would show an empty list. A tag the project offers stays, so a suggestion picked before
  // any ticket carries it still filters.
  // Read after mount: the project may answer before React has hydrated this page (the layout around it asks
  // first), and a heading drawn from it would not match the server's, which had no project yet.
  const hydrated = useHydrated()
  // A project that could not be read says nothing about its tags: a tag is judged only once its stages are here.
  const known = hydrated && scoped.columns.length > 0
  // Until then the heading is in the words of the project the page opened with.
  const { lead: openingLead } = useProjectFrame(undefined)
  const lead = known ? scoped.lead : openingLead
  // The Tags and State filters of the List reach the lanes too, unsearched: every ticket not archived, lanes
  // included, each row saying whose lane it is. With neither filter the List is the top level, as the board is.
  const filtering = Boolean(tag || parseWorkStates(state).length)
  // The State filter's own numbers count them as well, from the moment it is opened.
  const [counting, setCounting] = useState(false)
  const everyTicket = useQuery({
    ...ticketsQuery(id, 'all'),
    enabled: filtering || (view === 'list' && counting),
    refetchInterval: 10_000,
  })
  // The List and the Board both know the lanes' tags: a tag only a lane carries is kept (the Board says
  // where its lanes are), and a tag nobody carries is dropped. The archive applies no tags, so it is left alone. The lane-wide list may be a cached copy: before
  // a picked tag is judged unknown, that list is fetched afresh (once per tag), and a failed load keeps the tag.
  const lanesCount = view !== 'archived' && filtering
  // The Board's hint: a tag that no top-level ticket carries (whatever the State filter) but a lane does, named
  // as the project spells it. The Board shows the top level only, so the hint says where the lanes are.
  const laneTagName =
    view === 'board' &&
    tag &&
    data !== undefined &&
    !data.some((x) => x.tags.some((y) => y.toLowerCase() === tag.toLowerCase()))
      ? (everyTicket.data ?? [])
          .flatMap((x) => (x.parent ? x.tags : []))
          .find((y) => y.toLowerCase() === tag.toLowerCase())
      : undefined
  const checkedTag = useRef<string | null>(null)
  useEffect(() => {
    if (!tag) checkedTag.current = null
    if (isLoading || !data || !known || !tag || view === 'archived') return
    if (lanesCount) {
      if (everyTicket.isFetching || !everyTicket.data) return
      if (checkedTag.current !== tag) {
        checkedTag.current = tag
        void everyTicket.refetch()
        return
      }
    }
    const lower = tag.toLowerCase()
    const live = [...data, ...(lanesCount ? (everyTicket.data ?? []) : [])]
    if (live.some((t) => t.tags.some((x) => x.toLowerCase() === lower))) return
    if (scoped.tagSuggestions.some((x) => x.toLowerCase() === lower)) return
    navigate({ search: (s) => ({ ...s, tag: undefined }), replace: true })
    keepFilters(id, '', state)
  }, [
    isLoading,
    everyTicket.isFetching,
    everyTicket.data,
    data,
    known,
    tag,
    id,
    state,
    navigate,
    lanesCount,
    view,
  ])
  // Reset clears the tag, the states and the search, and what the project remembers of them.
  // A state the page does not know is no filter: the list shows every ticket, and Reset is not offered.
  // The archive is only searched: a tag or a state chosen on the Board narrows nothing there.
  const filtered = Boolean(searching || (view !== 'archived' && (tag || parseWorkStates(state).length)))
  const resetFilters = () => {
    forget(filtersKey(id))
    navigate({ search: (s) => ({ ...s, tag: undefined, state: undefined, q: undefined }), replace: true })
  }
  // The State filter keeps the rows whose work-state line is one of the chosen states, with the Tags filter.
  const chosen = parseWorkStates(state)
  const stateOf = (t: TicketRow) => rowWorkLine(t, scoped.stagesOf(t.projectId))?.state ?? null
  const stated = (t: TicketRow) => view === 'archived' || stateMatches(stateOf(t), chosen)
  const filterStates = (next: WorkLineState[]) => {
    const joined = next.join(',')
    navigate({ search: (s) => ({ ...s, state: joined || undefined }), replace: true })
    keepFilters(id, tag, joined)
  }
  // The rows the List draws unsearched: with a filter on, every ticket not archived, or, while that list
  // has not loaded (or failed), the top level, so a filter still finds the top-level tickets it matches.
  const laneWide = view === 'list' && filtering
  const unsearched = laneWide && everyTicket.data ? everyTicket.data : (data ?? [])
  // The error of the list on show while none of it was read: said in its place, since "no tickets" is an answer.
  const unread =
    view === 'archived' ? !archived && archiveError : !data && !(laneWide && everyTicket.data) && error
  // How many of the rows the Tags filter leaves are in each state, so the State filter can say: what a pick shows, which
  // on the List is the lanes too.
  const pickable = view === 'list' ? (everyTicket.data ?? unsearched) : unsearched
  const inTag = (searching ? (found.data ?? []) : pickable).filter(tagged)
  const counts = Object.fromEntries(
    WORK_LINE_STATES.map((s) => [s, inTag.filter((t) => stateOf(t) === s).length]),
  ) as Record<WorkLineState, number>
  // The search narrows the List and the Archived tickets: the archive shows every ticket it finds.
  const kept = (t: TicketRow) => tagged(t) && stated(t)
  const shown = unsearched.filter(kept)
  const listed = searching ? (found.data ?? []).filter(kept) : shown
  // With nothing to draw: no ticket yet, or none that the filters keep. A search says what it did not find.
  const empty = filtered
    ? t('ticketBoard.noneMatch')
    : t('ticketBoard.empty', { button: t('newTicket.newTicket') })
  // With nothing found, the box in the place of the rows offers the way back: Reset filters, or, where a search is all
  // that narrows, Clear search. The Board keeps its columns, and has no box.
  const narrowed = view !== 'archived' && Boolean(tag || chosen.length)
  // None while a first search is still on its way.
  const counted = filtered && !(searching && found.data === undefined)
  const boxResets =
    listed.length === 0 &&
    (searching
      ? !narrowed && found.data !== undefined && !found.isPlaceholderData
      : view === 'list' && narrowed && !unread && !(laneWide ? everyTicket.isLoading : isLoading))
  const emptyList = filtered ? (
    <NothingFound action={t('common.resetFilters')} onAction={resetFilters}>
      {empty}
    </NothingFound>
  ) : (
    <Empty>{empty}</Empty>
  )
  // A view picked arrives like a page does. The List's rows already arrive one after the other, so the
  // List with rows to show is left to them; a filter, a search or tickets read again are no arrival.
  const content = useRef<HTMLDivElement>(null)
  usePageArrive(content, view, view === 'list' && listed.length > 0)
  return (
    <div className="space-y-4">
      {/* One line where there is room for all of it. Below that New ticket sits beside the name, over the filters:
            at their end it took a row of its own on a phone, left the screen on a tablet, and broke the name in
            two on a small laptop. */}
      <div className="@container">
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-4 @min-[62rem]:flex @min-[62rem]:flex-wrap @min-[62rem]:justify-between @min-[62rem]:gap-4">
          <div className="@min-[62rem]:min-w-32 @min-[62rem]:flex-1">
            <h1 className={PAGE_TITLE}>{boardLabel(lead, t)}</h1>
          </div>
          <div className="contents @min-[62rem]:ml-auto @min-[62rem]:flex @min-[62rem]:max-w-full @min-[62rem]:shrink-0 @min-[62rem]:flex-wrap @min-[62rem]:items-center @min-[62rem]:gap-1.5">
            <div className="order-last col-span-full flex flex-wrap items-center gap-2 @min-[62rem]:contents">
              {view !== 'archived' && (
                <StateFilter
                  value={chosen}
                  counts={counts}
                  brief={chosen.length > (tag ? 0 : 1)}
                  onChange={filterStates}
                  onOpen={setCounting}
                />
              )}
              {view !== 'archived' && <TagFilter projectId={id} value={tag} onChange={filterTag} />}
              {/* The rows on screen, whatever narrows them. */}
              {counted && <FilterCount count={listed.length} />}
              {/* A first search brings it with its count, not before it: on a phone it then moved to the next row. */}
              {(counted || narrowed) && !boxResets && (
                <Tip content={t('ticketList.resetFiltersTip')}>
                  {/* An icon beside the filters: with its words, one filter took the header past its one line. A
                    phone, where the header wraps and nothing hovers, says them. */}
                  <Button variant="ghost" size="sm" className="sm:w-7 sm:px-0" onClick={resetFilters}>
                    <FunnelX className="max-sm:hidden sm:size-4" />
                    <span className="sm:sr-only">{t('common.resetFilters')}</span>
                  </Button>
                </Tip>
              )}
              <Tabs value={view} onValueChange={(v) => pickView(v as View)}>
                <TabsList>
                  <TabsTrigger value="board" aria-label={t('ticketList.board')}>
                    <Columns3 /> {t('ticketList.board')}
                  </TabsTrigger>
                  <TabsTrigger value="list" aria-label={t('ticketList.list')}>
                    <List /> {t('ticketList.list')}
                  </TabsTrigger>
                  <TabsTrigger value="archived" aria-label={t('ticketList.archived')}>
                    <Archive /> {t('ticketList.archived')}
                  </TabsTrigger>
                </TabsList>
              </Tabs>
            </div>
            <div className="flex items-center gap-2 @min-[62rem]:contents">
              {/* The board's stage buttons: shown only while the board is on screen and scrolls sideways. */}
              {view === 'board' &&
                (isLoading ? <StageScrollPlaceholder /> : <StageScroll scroller={boardScroller} />)}
              <NewTicket projectId={id} />
            </div>
          </div>
        </div>
      </div>
      <ListErrors
        id={id}
        scope={searching ? scope : view === 'archived' ? 'archived' : 'root'}
        q={searching}
      />
      {/* A list that could not be read again says so over the rows it had. */}
      {scoped.combined && !unread && (error ?? scoped.error) != null && !searching && (
        <p role="alert" className="text-sm break-words text-destructive">
          {errorMessage(error ?? scoped.error)}
        </p>
      )}
      {/* The search of the List and the Archived tickets keeps its own row under the header. */}
      {view !== 'board' && <TicketSearch q={q} onSearch={search} />}
      <div ref={content} data-view={view}>
        {searching ? (
          // A search not answered yet says nothing about its query: the rows kept from the last one
          // show, dimmed, or none at all: the skeleton.
          found.data === undefined || (found.isPlaceholderData && listed.length === 0) ? (
            found.isError ? (
              <p className="text-sm text-destructive">{errorMessage(found.error)}</p>
            ) : (
              <RowsLoading />
            )
          ) : listed.length === 0 ? (
            <NothingFound action={t('ticketList.clearSearchAria')} onAction={() => search('')}>
              {t('ticketList.noMatch', { query: searching })}
            </NothingFound>
          ) : (
            <div className={cn('transition-opacity', slowSearch && 'opacity-60')}>
              {view === 'archived' ? (
                <ArchivedList
                  view={scoped}
                  items={listed}
                  onRestore={(ticketId) => restore.mutate(ticketId)}
                  restoring={restore.isPending ? restore.variables : undefined}
                />
              ) : (
                <TicketList scopeId={id} view={scoped} items={listed} empty={emptyList} />
              )}
            </div>
          )
        ) : unread ? (
          <LoadFailed error={unread} text={t('ticketList.loadError', { error: errorMessage(unread) })} />
        ) : view === 'archived' ? (
          archiveLoading ? (
            <RowsLoading />
          ) : (
            <ArchivedList
              view={scoped}
              items={archived ?? []}
              onRestore={(ticketId) => restore.mutate(ticketId)}
              restoring={restore.isPending ? restore.variables : undefined}
            />
          )
        ) : (laneWide ? everyTicket.isLoading : isLoading) ? (
          view === 'list' ? (
            <RowsLoading />
          ) : (
            <BoardLoading view={scoped} />
          )
        ) : view === 'list' ? (
          <TicketList scopeId={id} view={scoped} items={shown} empty={emptyList} />
        ) : (
          <>
            {laneTagName && (
              <p className="text-sm text-muted-foreground">
                {t('ticketList.laneTagHint', { tag: laneTagName })}
              </p>
            )}
            <TicketBoard
              scopeId={id}
              view={scoped}
              items={shown}
              every={data}
              onMove={(ticketId, status) => {
                const ticket = shown.find((t) => t.id === ticketId)
                if (ticket && isSendBackMove(scoped.stagesOf(ticket.projectId), ticket.status, status)) {
                  setSendBackError(null)
                  setSendBack({ ticketId, status })
                  return
                }
                move.mutate({ ticketId, status })
              }}
              onPlace={placeBy}
              onArchiveAll={(column, tickets) => archiveAll.mutate({ column, tickets })}
              scroller={boardScroller}
              empty={empty}
            />
          </>
        )}
      </div>
      <SendBackDialog
        open={sendBack !== null}
        pending={sendBackMove.isPending}
        error={sendBackError}
        onPick={(reason) => {
          if (!sendBack) return
          setSendBackError(null)
          sendBackMove.mutate({ ...sendBack, sendBackReason: reason })
        }}
        onCancel={() => {
          if (sendBackMove.isPending) return
          setSendBack(null)
          setSendBackError(null)
        }}
      />
    </div>
  )
}

/** The projects whose part of the list shown could not be read. Reads the answer the page has, asking nothing more. */
function ListErrors({ id, scope, q }: { id: string; scope: TicketsScope; q: string }) {
  const { data } = useQuery({ ...ticketsQuery(id, scope, q), select: headOf, enabled: false })
  return <ScopeErrors head={data} />
}

/** The board's stage buttons, disabled, while the tickets load: the header keeps its place. */
function StageScrollPlaceholder() {
  const { t } = useTranslation()
  return (
    <div className="hidden gap-1 md:flex">
      <Button variant="outline" size="icon" disabled aria-label={t('ticketBoard.previousStage')}>
        <ChevronLeft />
      </Button>
      <Button variant="outline" size="icon" disabled aria-label={t('ticketBoard.nextStage')}>
        <ChevronRight />
      </Button>
    </div>
  )
}

/** The board while its tickets load: a column per stage, each with a few cards, as wide as the real ones. */
function BoardLoading({ view }: { view: ScopeView }) {
  const { t } = useTranslation()
  const stages = view.columns
  const columns = stages.length > 0 ? stages.map((s) => s.name) : [null, null, null, null, null]
  return (
    <DelayedLoading label={t('loading.tickets')}>
      <div className="flex flex-col gap-3 overflow-x-hidden pb-2 md:min-h-80 md:flex-row" aria-hidden>
        {columns.map((name, i) => (
          <div
            key={i}
            className={cn(
              'flex w-full shrink-0 flex-col rounded-lg bg-muted/40 p-2 md:w-72',
              i > 0 && 'max-md:hidden',
            )}
          >
            <div className="mb-2 flex h-4 items-center justify-between px-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">
              {name ? <span className="truncate">{name}</span> : <Skeleton className="h-3 w-20" />}
              <Skeleton className="h-3 w-4" />
            </div>
            <div className="space-y-2">
              {Array.from({ length: 6 }, (_, j) => (
                <div key={j} className="h-20 space-y-2 rounded-md border bg-card p-2.5">
                  <Skeleton className="h-4 w-4/5" />
                  <Skeleton className="h-3 w-1/3" />
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </DelayedLoading>
  )
}

/** The List or the Archived tickets while they load: bordered rows as tall as the real ones. */
function RowsLoading() {
  const { t } = useTranslation()
  return (
    <DelayedLoading label={t('loading.tickets')}>
      <ul className="divide-y rounded-lg border" aria-hidden>
        {Array.from({ length: 6 }, (_, i) => (
          <li key={i} className="flex h-[46px] items-center gap-3 px-3">
            <Skeleton className="h-5 w-20 shrink-0" />
            <Skeleton className="h-4 w-2/3" />
          </li>
        ))}
      </ul>
    </DelayedLoading>
  )
}

/**
 * The work states the Board and the List are narrowed to (`?state=`): each state with its icon, its name
 * and how many of the tickets the Tags filter leaves are in it. Several can be checked; none checked keeps
 * every ticket.
 */
function StateFilter({
  value,
  counts,
  brief,
  onChange,
  onOpen,
}: {
  value: WorkLineState[]
  counts: Record<WorkLineState, number>
  /** With a tag picked too, or several states: on a computer their icons say them, so the header keeps its one line. */
  brief: boolean
  onChange: (states: WorkLineState[]) => void
  onOpen: (open: boolean) => void
}) {
  const { t } = useTranslation()
  const toggle = (s: WorkLineState, on: boolean) =>
    onChange(WORK_LINE_STATES.filter((x) => (x === s ? on : value.includes(x))))
  // What it is narrowed to, as the Tags one beside it says.
  const names = value.map((s) => workStateName(s, t)).join(', ')
  const icons = brief ? value.slice(0, 3) : value.slice(0, 1)
  const more = (shown: number) => (value.length > shown ? `+${value.length - shown}` : '')
  return (
    <div className="flex items-center gap-1">
      <Popover onOpenChange={onOpen}>
        <Tip content={brief ? names : ''}>
          <PopoverTrigger
            // A picker as the Tags one beside it: a look that draws its fields and arrows its own way does it here too.
            data-slot="combobox-trigger"
            data-size="sm"
            aria-label={names || undefined}
            className={cn(comboboxTriggerClass, 'min-w-0', value.length === 0 && 'text-muted-foreground')}
          >
            {value.length === 0 && <CircleDot className="text-muted-foreground" />}
            {icons.map((s, i) => {
              const { Icon, tone } = WORK_STATE_ICON[s]
              return <Icon key={s} aria-hidden className={cn(tone, i > 0 && 'max-lg:hidden')} />
            })}
            <span className={brief ? 'lg:hidden' : undefined}>
              {value[0] ? workStateName(value[0], t) : t('ticketList.allStates')}
            </span>
            <span className="tabular-nums text-muted-foreground empty:hidden lg:hidden">{more(1)}</span>
            <span className="tabular-nums text-muted-foreground empty:hidden max-lg:hidden">{more(3)}</span>
            <ChevronDown className="pointer-events-none size-4 text-muted-foreground" />
          </PopoverTrigger>
        </Tip>
        <PopoverContent align="end" className="w-56 gap-0.5 p-1">
          {WORK_LINE_STATES.map((s) => {
            const { Icon, tone } = WORK_STATE_ICON[s]
            return (
              <label
                key={s}
                className="flex min-h-7 cursor-pointer items-center gap-2 rounded-sm px-2 text-sm hover:bg-muted"
              >
                <Checkbox
                  aria-label={workStateName(s, t)}
                  checked={value.includes(s)}
                  onCheckedChange={(on) => toggle(s, on)}
                />
                <Icon aria-hidden className={`size-4 shrink-0 ${tone}`} />
                <span className="min-w-0 flex-1">{workStateName(s, t)}</span>
                <span className="tabular-nums text-muted-foreground">{counts[s]}</span>
              </label>
            )
          })}
        </PopoverContent>
      </Popover>
      {value.length > 0 && (
        <Tip content={t('ticketList.clearState')}>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => onChange([])}
            aria-label={t('ticketList.clearState')}
          >
            <X />
          </Button>
        </Tip>
      )}
    </div>
  )
}

/** How long the tag filter's search waits for the typing to pause before it asks the server, in ms. */
const TAG_SEARCH_DELAY = 200
/** "All tags": no tag at all, so no tag, whatever it is spelled, can be taken for it. */
const ALL_TAGS = { all: true } as const
type TagChoice = string | typeof ALL_TAGS
/** Every page of the tag filter's list, under one key per project: dropped whenever it opens. */
const tagsKey = (projectId: string) => ['projectTags', projectId] as const

/**
 * The tag the Board and the List are narrowed to (`?tag=`): the project's suggestions and the tags its
 * tickets carry, most used first. A tag from a link that none of them has is offered too.
 *
 * Its popup lists them a page at a time from the server (GET /api/projects/:id/tags), the next one when
 * the end of the list comes into view, and searches them all there. Each is written in its chip's colour.
 */
function TagFilter({
  projectId,
  value,
  onChange,
}: {
  projectId: string
  value: string
  onChange: (tag: string) => void
}) {
  const { t: tr } = useTranslation()
  const qc = useQueryClient()
  const { data: loaded } = useProject(projectId)
  const { tagSuggestions } = useScopeView(projectId)
  // Read after mount, as the page's heading is: the server drew the tag as the address spells it.
  const hydrated = useHydrated()
  const project = hydrated ? loaded : undefined
  // The tag picked, in the casing the project uses for it: what the trigger shows and the list holds.
  const tags = tagChoices(hydrated ? tagSuggestions : [], project?.usedTags ?? [], [], project?.tagWeek)
  const current = tags.find((t) => t.toLowerCase() === value.toLowerCase()) ?? value
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  // The search the server is asked for: the field's text once the typing pauses.
  const [searched, setSearched] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => setSearched(query.trim()), TAG_SEARCH_DELAY)
    return () => clearTimeout(timer)
  }, [query])
  // A search longer than any tag can be matches none: it is not asked (the server refuses a long one),
  // and only a longer tag from a link could hold it.
  const asked = searched.length <= MAX_TAG_LENGTH
  // One list per search: a page answered for an older one lands under its own key, never in this list.
  const {
    data,
    error,
    isPending,
    refetch,
    hasNextPage,
    fetchNextPage,
    isFetchingNextPage,
    isFetchNextPageError,
  } = useInfiniteQuery({
    queryKey: [...tagsKey(projectId), searched, current],
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams()
      if (pageParam) params.set('cursor', pageParam)
      if (searched) params.set('q', searched)
      if (current) params.set('include', current)
      return get<{ tags: string[]; next: string | null }>(`/api/projects/${projectId}/tags?${params}`)
    },
    initialPageParam: '',
    getNextPageParam: (last) => last.next ?? undefined,
    enabled: open && asked,
  })
  // Each tag once in any casing, whatever the pages hold: an option is keyed by its tag.
  const shown = useMemo(() => {
    if (!asked) return matchTags(current ? [current] : [], searched)
    const seen = new Set<string>()
    return (data?.pages.flatMap((p) => p.tags) ?? []).filter((t) => {
      const key = t.toLowerCase()
      return !seen.has(key) && Boolean(seen.add(key))
    })
  }, [asked, current, searched, data])
  // Typed but not asked yet, or asked and not answered: the list says nothing about this search yet.
  const waiting = query.trim() !== searched || (asked && isPending)
  // A search lists the tags it matches; "All tags" is there when nothing is typed.
  const searching = query.trim() !== ''
  const choices: TagChoice[] = [...(searching ? [] : [ALL_TAGS]), ...(waiting ? [] : shown)]
  // Enter pressed on a search still waiting for its answer: the first tag is taken when it is here.
  const entered = useRef(false)
  useEffect(() => {
    if (!entered.current || waiting) return
    entered.current = false
    if (!shown[0]) return
    onChange(shown[0])
    setOpen(false)
  }, [waiting, shown, onChange])
  return (
    <div className="flex min-w-0 items-center gap-1">
      <Combobox<TagChoice>
        value={value ? current : ALL_TAGS}
        onValueChange={(v) => onChange(typeof v === 'string' ? v : '')}
        items={choices}
        filteredItems={choices}
        inputValue={query}
        onInputValueChange={(typed) => {
          entered.current = false
          setQuery(typed)
        }}
        open={open}
        onOpenChange={(next) => {
          entered.current = false
          // Opened, it starts over from the first page, fresh from the server.
          if (next) qc.removeQueries({ queryKey: tagsKey(projectId) })
          setOpen(next)
        }}
        // Closed, the search goes.
        onOpenChangeComplete={(isOpen) => {
          if (isOpen) return
          setQuery('')
          setSearched('')
        }}
        itemToStringLabel={(c) => (typeof c === 'string' ? c : tr('ticketList.allTags'))}
        itemToStringValue={(c) => (typeof c === 'string' ? c : '')}
      >
        <ComboboxTrigger
          size="sm"
          aria-label={tr('ticketList.filterByTag')}
          className={cn('max-w-56 min-w-0', !value && 'text-muted-foreground')}
        >
          <Tags className="text-muted-foreground" />
          <ComboboxValue />
        </ComboboxTrigger>
        <ComboboxContent aria-label={tr('ticketList.tags')}>
          <ComboboxInput
            placeholder={tr('ticketList.searchTags')}
            aria-label={tr('ticketList.searchTags')}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && searching && waiting && !composing(e)) entered.current = true
            }}
          />
          <ComboboxScroller>
            <ComboboxList>
              {!searching && <ComboboxItem value={ALL_TAGS}>{tr('ticketList.allTags')}</ComboboxItem>}
              {!waiting &&
                shown.map((t) => (
                  <ComboboxItem
                    key={t}
                    value={t}
                    className="duration-base ease-enter animate-in fade-in-0 slide-in-from-top-1 motion-reduce:animate-none"
                  >
                    <span className={tagTextClass(t)}>{t}</span>
                  </ComboboxItem>
                ))}
            </ComboboxList>
            {error && !isFetchNextPageError ? (
              <TagsError onRetry={() => void refetch()} />
            ) : waiting ? (
              <div className="min-h-7">
                <DelayedLoading
                  label={tr('loading.tags')}
                  className="flex min-h-7 items-center justify-center"
                >
                  <span className="inline-flex items-center gap-2 text-xs text-muted-foreground">
                    <Loader2 className="size-3.5 motion-safe:animate-spin" /> {tr('ticketList.loadingTags')}
                  </span>
                </DelayedLoading>
              </div>
            ) : (
              <>
                {shown.length === 0 && (
                  <p className="px-1.5 py-1 text-sm text-muted-foreground">{tr('ticketList.noTagsMatch')}</p>
                )}
                {isFetchNextPageError ? (
                  <TagsError onRetry={() => void fetchNextPage()} />
                ) : (
                  hasNextPage && <MoreTags loading={isFetchingNextPage} onNear={() => void fetchNextPage()} />
                )}
              </>
            )}
          </ComboboxScroller>
        </ComboboxContent>
      </Combobox>
      {value && (
        <>
          <Tip content={tr('ticketList.showEveryTag')}>
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={() => onChange('')}
              aria-label={tr('ticketList.clearTag')}
            >
              <X />
            </Button>
          </Tip>
        </>
      )}
    </div>
  )
}

/**
 * The end of the tag filter's list while it holds more: "Loading tags…" while a page is on its way, and
 * once it nears the bottom of the list's scroller, a call for the next page (`onNear`), as the
 * Gallery's MoreFiles does.
 */
function MoreTags({ loading, onNear }: { loading: boolean; onNear?: () => void }) {
  const { t } = useTranslation()
  const ref = useRef<HTMLDivElement>(null)
  const near = useRef(onNear)
  useEffect(() => {
    near.current = onNear
  })
  useEffect(() => {
    const el = ref.current
    if (!el || loading) return
    const io = new IntersectionObserver(([e]) => e?.isIntersecting && near.current?.(), {
      root: el.closest('[data-slot="combobox-scroller"]'),
      rootMargin: '0px 0px 32px 0px',
    })
    io.observe(el)
    return () => io.disconnect()
  }, [loading])
  return (
    <div ref={ref} data-slot="more-tags" className="flex min-h-7 items-center justify-center" role="status">
      {loading && (
        <span className="inline-flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" /> {t('ticketList.loadingTags')}
        </span>
      )}
    </div>
  )
}

/** A page of the tag filter's list the server did not give: said quietly, with a way to ask again. */
function TagsError({ onRetry }: { onRetry: () => void }) {
  const { t } = useTranslation()
  return (
    <p className="flex items-center gap-2 px-1.5 py-1 text-xs text-muted-foreground" role="status">
      {t('ticketList.couldNotLoadTags')}
      <button type="button" className="underline hover:text-foreground" onClick={onRetry}>
        {t('loading.retry')}
      </button>
    </p>
  )
}

/**
 * The search over the List and the Archived tickets. What is typed goes to the URL (`?q=`) once the
 * typing pauses; Escape or the clear button empty it at once.
 */
function TicketSearch({ q, onSearch }: { q: string; onSearch: (q: string) => void }) {
  const { t } = useTranslation()
  const [text, setText] = useState(q)
  // The query this field last sent: another one in the URL came from elsewhere (a link, Back).
  const sent = useRef(q)
  const send = useRef(onSearch)
  send.current = onSearch
  useEffect(() => {
    if (q === sent.current) return
    sent.current = q
    setText(q)
  }, [q])
  useEffect(() => {
    const next = text.trim()
    if (next === sent.current) return
    const typing = setTimeout(() => {
      sent.current = next
      send.current(next)
    }, 250)
    return () => clearTimeout(typing)
  }, [text])
  const clear = () => {
    setText('')
    sent.current = ''
    send.current('')
  }
  return (
    <div className="relative w-full max-w-sm">
      <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        type="search"
        aria-label={t('ticketList.searchTickets')}
        placeholder={t('ticketList.searchPlaceholder')}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Escape' || !text) return
          // Held back in the middle of a word too: Chrome empties a search field on Escape by itself.
          e.preventDefault()
          if (!composing(e)) clear()
        }}
        className="pr-8 pl-8 [&::-webkit-search-cancel-button]:hidden"
      />
      {text && (
        <button
          type="button"
          aria-label={t('ticketList.clearSearchAria')}
          onClick={clear}
          className="absolute top-1/2 right-1.5 flex size-6 -translate-y-1/2 items-center justify-center rounded text-muted-foreground hover:text-foreground"
        >
          <X className="size-4" />
        </button>
      )}
    </div>
  )
}
