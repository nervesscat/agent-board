import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, createFileRoute, useRouter } from '@tanstack/react-router'
import { ExternalLink, GitMerge, PauseCircle, PlayCircle, Ticket } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { z } from 'zod'

import { ChipTabs } from '#/components/Chips'
import { Empty } from '#/components/Empty'
import { DelayedLoading } from '#/components/Loading'
import { HostToolFix } from '#/components/HostToolFix'
import { LoadFailed } from '#/components/LoadProblem'
import { PAGE_TITLE } from '#/components/PageTitle'
import { PrState } from '#/components/PrState'
import { RefreshButton } from '#/components/RefreshButton'
import { ReviewResultDialog, VERDICT_OUTDATED, verdictTone } from '#/components/ReviewResult'
import { LeftOut, RowProjectName, ScopeErrors } from '#/components/Scope'
import { Badge, CountBadge } from '#/components/ui/badge'
import { Button, buttonVariants } from '#/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '#/components/ui/dialog'
import { Skeleton } from '#/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '#/components/ui/tabs'
import { Textarea } from '#/components/ui/textarea'
import { Tip } from '#/components/ui/tooltip'
import { errorMessage, get, patch, type CombinedPrs, type PrRow } from '#/lib/api'
import { ago, shortSha, stamp } from '#/lib/format'
import {
  inQueue,
  PR_FILTERS,
  PR_REVIEWERS,
  stageCount,
  waitingCount,
  type PrFilter,
  type PrReviewer,
} from '#/lib/prQueue'
import { headOf, isCombined, itemsOf } from '#/lib/combined'
import { named } from '#/lib/named'
import { useProject } from '#/lib/project'
import { useScopeView } from '#/lib/scopeView'
import { recall, remember, useRestoreRemembered, whenArrived } from '#/lib/remembered'
import { anchorId, cameBack, useAnchor, useReveal } from '#/lib/reveal'
import { submitKey } from '#/lib/submitKey'

// ?result=<id> opens that review result over the queue (a verdict on a card links there); ?filter= is
// the filter picked (none, or one not offered: the one this browser remembers, else To review);
// ?reviewer= is the To review switch picked (Involving me, or Just me as reviewer: none, or a value
// not offered: the one this browser remembers, else Involving me; its value stays `all`, so an old
// link keeps its meaning). A link that names the switch and no filter is for To review, whatever
// filter this browser remembers. A link lands on a PR's card as #pr-<id>, on a reply to the review
// result as #reply-<id> (src/lib/reveal.ts).
export const Route = createFileRoute('/projects/$id/prs')({
  component: PrQueue,
  // A PR queue of another project is a new page: its stage starts from Pending, as a plain visit does.
  remountDeps: ({ params }) => params.id,
  validateSearch: z.object({
    result: z.number().int().positive().optional().catch(undefined),
    filter: z.enum(PR_FILTERS).optional().catch(undefined),
    reviewer: z.enum(PR_REVIEWERS).optional().catch(undefined),
  }),
})

const TABS = [{ key: 'pending' }, { key: 'reviewed' }, { key: 'on_hold' }, { key: 'done' }] as const

const FILTERS: { key: PrFilter }[] = [{ key: 'me' }, { key: 'others' }, { key: 'all' }]
// The To review switch, in the same tab row as the filters: the whole side, or the PRs whose review
// GitHub still asks of me (`requested`). Shown only while To review is picked.
const REVIEWERS: { key: PrReviewer; label: 'prQueue.reviewers.involving' | 'prQueue.reviewers.mine' }[] = [
  { key: 'all', label: 'prQueue.reviewers.involving' },
  { key: 'mine', label: 'prQueue.reviewers.mine' },
]
// A tab's underline, drawn by the line style only (these are the default style), hangs 5px below it:
// without it, nothing of a tab reaches outside its list, so the list has nothing to scroll.
const NO_UNDERLINE = 'after:hidden'
// What GitHub's review state of mine says, as a word (any other state shows as GitHub names it).
const MY_REVIEW: Record<
  string,
  | 'prQueue.myReviewState.approved'
  | 'prQueue.myReviewState.changes_requested'
  | 'prQueue.myReviewState.commented'
  | 'prQueue.myReviewState.dismissed'
  | 'prQueue.myReviewState.pending'
> = {
  approved: 'prQueue.myReviewState.approved',
  changes_requested: 'prQueue.myReviewState.changes_requested',
  commented: 'prQueue.myReviewState.commented',
  dismissed: 'prQueue.myReviewState.dismissed',
  pending: 'prQueue.myReviewState.pending',
}
// The last filter picked is remembered in this browser, for a visit whose URL names none.
const FILTER_KEY = 'prs.filter'
// The last To review switch picked, the same way. It is kept while Waiting on others is shown, so
// going back to To review finds it again.
const REVIEWER_KEY = 'prs.reviewer'
// Every project's queue has one choice between them; the queue of several projects has its own.
const keyFor = (key: string, id: string) => (isCombined(id) ? `${key}.${id}` : key)
/** How soon a queue of several projects is read again while GitHub is still being read for some of them, in ms. */
const REFRESHING_EVERY = 3_000

/** Whether some of the projects are being read from GitHub: a later read has what that brings. */
const reading = (answer: PrRow[] | CombinedPrs | undefined) =>
  answer !== undefined && !Array.isArray(answer) && answer.refreshing.length > 0

function PrQueue() {
  const { t: tr } = useTranslation()
  const { id } = Route.useParams()
  const { result, filter: picked, reviewer: pickedReviewer } = Route.useSearch()
  const navigate = Route.useNavigate()
  const qc = useQueryClient()
  const key = ['prs', id]
  const view = useScopeView(id)
  const { data: project } = useProject(id)
  const repos = project?.repos ?? view.projects.flatMap((p) => p.repos)
  const baseOf = (pr: PrRow) => repos.find((r) => r.id === pr.repoId)?.baseBranch
  const filterKey = keyFor(FILTER_KEY, id)
  const reviewerKey = keyFor(REVIEWER_KEY, id)
  // The tab and the list both follow the URL, so the server's render and the browser's agree.
  const filter = picked ?? 'me'
  // The switch is To review's alone (the other choices have no narrowing): Involving me elsewhere.
  const reviewer = pickedReviewer ?? 'all'
  // A link that names the switch and no filter is for To review: it is read once, as the page opens,
  // since the remembered switch is later put in the URL too.
  const [forReview] = useState(pickedReviewer !== undefined)
  const unnamed = forReview ? 'me' : undefined
  // Whether the stage or the filter shown is one the reader picked, since a link last set the stage.
  const picks = useRef(false)
  // Put in the URL for the reader (the remembered one, or the one that shows a linked PR): the link's
  // anchor stays. A filter the reader picks ends what the link had to show.
  const showFilter = (f: PrFilter) =>
    navigate({ search: (s) => ({ ...s, filter: f }), hash: true, replace: true })
  useRestoreRemembered(filterKey, picked ?? unnamed, PR_FILTERS, showFilter)
  // The switch's choice is kept the same way: in the URL (so a reload and a link keep it) and in this
  // browser for a visit without one.
  const showReviewer = (r: PrReviewer) =>
    navigate({ search: (s) => ({ ...s, reviewer: r }), hash: true, replace: true })
  useRestoreRemembered(reviewerKey, pickedReviewer, PR_REVIEWERS, showReviewer)
  const pickFilter = (f: PrFilter) => {
    picks.current = true
    navigate({ search: (s) => ({ ...s, filter: f }), replace: true })
    remember(filterKey, f)
  }
  const pickReviewer = (r: PrReviewer) => {
    // The switch is To review's, so its side goes in the URL with the choice: the link says both.
    navigate({ search: (s) => ({ ...s, filter: 'me', reviewer: r }), replace: true })
    remember(reviewerKey, r)
  }
  const {
    data: answer,
    isFetching,
    error,
  } = useQuery({
    queryKey: key,
    queryFn: () => get<PrRow[] | CombinedPrs>(`/api/projects/${id}/prs`),
    refetchInterval: (q) => (reading(q.state.data) ? REFRESHING_EVERY : 60_000),
  })
  const data = answer && itemsOf(answer)
  const head = headOf(answer)
  // Several projects answer with what the board has, and GitHub is read behind it.
  const behind = reading(answer)
  const refresh = useMutation({
    mutationFn: () => get<PrRow[] | CombinedPrs>(`/api/projects/${id}/prs?refresh=1`),
    onSuccess: (rows) => qc.setQueryData(key, rows),
    onError: (err) => toast.error(errorMessage(err)),
  })
  // One predicate for the list, the chips and the counters, so they cannot disagree (src/lib/prQueue.ts).
  const shown = data?.filter((p) => inQueue(p, filter, reviewer)) ?? []

  const anchor = useAnchor()
  // The PR a link lands on: its stage's tab, once per link, and the filter and the switch that show it
  // (the side it waits on, and Involving me if Just me as reviewer hides it; All PRs for one that
  // involves me not) when what is in the URL (once it is there, remembered or not) hides it.
  const linkedId = anchorId(anchor?.holder ?? anchor?.target, 'pr')
  const linked = data?.find((p) => p.id === linkedId)
  // The filter and the switch this browser remembers, read after mount: undefined for none, null
  // until read.
  const [remembered, setRemembered] = useState<PrFilter | undefined | null>(null)
  const [rememberedReviewer, setRememberedReviewer] = useState<PrReviewer | undefined | null>(null)
  useEffect(() => {
    setRemembered(recall(filterKey, PR_FILTERS))
    setRememberedReviewer(recall(reviewerKey, PR_REVIEWERS))
  }, [])
  // What the list stays on: the filter and the switch in the URL, else To review and Involving me once
  // nothing remembered is to be put there; null while that is not known yet.
  const staying = picked ?? unnamed ?? (remembered === undefined ? 'me' : null)
  const stayingReviewer = pickedReviewer ?? (rememberedReviewer === undefined ? 'all' : null)
  // The anchor is brought into view once the list it is in has settled: the remembered filter and
  // switch put in the URL, then switched to what shows the linked PR if that hides it. Each switch
  // redraws the list, and an anchor revealed before them would be lost under them.
  const settled =
    staying !== null &&
    stayingReviewer !== null &&
    (!linked || inQueue(linked, staying, stayingReviewer)) &&
    (linkedId === null || data !== undefined)
  useReveal(anchor, { ready: settled })
  const [tab, setTab] = useState<(typeof TABS)[number]['key']>('pending')
  const pickTab = (t: (typeof TABS)[number]['key']) => {
    picks.current = true
    setTab(t)
  }
  const tabFor = useRef<string | null>(null)
  const switchedFor = useRef<string | null>(null)
  // The anchor this page last showed.
  const lastAnchor = useRef<string | null>(null)
  const back = cameBack()
  const router = useRouter()
  useEffect(() => {
    const hash = anchor?.hash ?? null
    if (lastAnchor.current !== hash) {
      // Another anchor, or one back after it was gone (a filter the reader picks, a review result
      // opened, drop it): a link followed to it is a new one, even to the same PR. Back or Forward to
      // it is the reader returning to where they were: what they picked since is kept. A stage
      // only a link set, or the one the page starts on, is nobody's, and the PR's stage shows again.
      const returning = back && picks.current
      lastAnchor.current = hash
      tabFor.current = returning ? hash : null
      switchedFor.current = returning ? hash : null
    }
    if (!anchor || !linked) return
    if (tabFor.current !== anchor.hash) {
      tabFor.current = anchor.hash
      picks.current = false
      setTab(linked.status)
    }
    if (staying !== null && stayingReviewer !== null && switchedFor.current !== anchor.hash) {
      const hash = anchor.hash
      if (inQueue(linked, staying, stayingReviewer)) {
        switchedFor.current = hash
        return
      }
      // Once the move to the page has finished, as the remembered filter (`whenArrived`): the PRs may
      // be drawn from the cache as it mounts. A render before then that changes what this reads waits
      // again. Both changes go in one move: the PR's side, and Involving me if that side is To review
      // and the switch would hide it. A PR that involves me not is shown by All PRs alone. Neither is
      // remembered: they are for this visit, as the filter is.
      return whenArrived(router, () => {
        switchedFor.current = hash
        if (!linked.involvesMe) return showFilter('all')
        const narrows = stayingReviewer === 'mine' && !linked.requested
        if (linked.waitingOn !== 'me' || !narrows) return showFilter(linked.waitingOn)
        navigate({
          search: (s) => ({ ...s, filter: linked.waitingOn, reviewer: 'all' }),
          hash: true,
          replace: true,
        })
      })
    }
  }, [anchor, linked, staying, stayingReviewer, back])

  return (
    <div className="space-y-4">
      {/* On a phone Refresh sits beside the name, over the filters: after them it took a row of its own. */}
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-4 sm:flex sm:flex-wrap sm:justify-between">
        <div className="flex items-center gap-1.5">
          <h1 className={PAGE_TITLE}>{tr('prQueue.title')}</h1>
          <LeftOut head={head} />
        </div>
        {/* The filter choices and Refresh sit top right on every filter, and wrap among themselves and,
            when they cannot sit beside the title, onto a line of their own: a phone shows no sideways scroll. */}
        <div className="contents sm:flex sm:min-w-0 sm:flex-wrap sm:items-center sm:gap-2">
          <Tabs
            value={filter}
            onValueChange={(v) => pickFilter(v as PrFilter)}
            className="max-w-full max-sm:order-last max-sm:col-span-full"
          >
            {/* Three choices with their counts do not fit one row of a phone: there they wrap onto a second. */}
            <TabsList className="max-w-full flex-wrap group-data-horizontal/tabs:h-auto sm:flex-nowrap sm:group-data-horizontal/tabs:h-8">
              {FILTERS.map((f) => (
                <Tip key={f.key} content={tr(`prQueue.filters.${f.key}.title`)}>
                  <TabsTrigger value={f.key} className={NO_UNDERLINE}>
                    {tr(`prQueue.filters.${f.key}.label`)}
                    {/* Not read yet, or not at all, is no count: a 0 says that nothing waits. */}
                    <CountBadge className="ml-1">
                      {data ? waitingCount(data, f.key, reviewer) : '–'}
                    </CountBadge>
                  </TabsTrigger>
                </Tip>
              ))}
            </TabsList>
          </Tabs>
          <RefreshButton
            busy={refresh.isPending || (isFetching && !behind)}
            spinning={refresh.isPending || behind}
            onClick={() => refresh.mutate()}
          />
        </div>
      </div>
      {error && data && (
        <p className="text-sm text-destructive">
          <HostToolFix>{errorMessage(error)}</HostToolFix>
        </p>
      )}
      <ScopeErrors head={head} />
      {!data ? (
        error ? (
          <LoadFailed error={error} text={tr('prQueue.loadError', { error: errorMessage(error) })} />
        ) : (
          // The queue's own shape: cards of two lines, not one grey block.
          <DelayedLoading label={tr('loading.page')} className="space-y-2">
            {[0, 1, 2].map((i) => (
              <div key={i} aria-hidden className="space-y-3 rounded-lg border p-3">
                <Skeleton className="h-4 w-1/2" />
                <Skeleton className="h-3 w-1/4" />
              </div>
            ))}
          </DelayedLoading>
        )
      ) : (
        <ChipTabs
          chips={TABS.map((t) => ({
            ...t,
            label: tr(`prQueue.tabs.${t.key}`),
            count: stageCount(data, filter, reviewer, t.key),
          }))}
          value={tab}
          onChange={pickTab}
          // Four stages do not fit one row on a phone: there they take two rows of two, so every stage
          // and its count shows without the list or the page scrolling.
          listClassName="grid w-full grid-cols-2 group-data-horizontal/tabs:h-auto sm:inline-flex sm:w-fit sm:group-data-horizontal/tabs:h-8"
          // The To review switch sits on the stages' row, to its right, and shows only there.
          trailing={
            filter === 'me' ? (
              <Tabs value={reviewer} onValueChange={(v) => pickReviewer(v as PrReviewer)}>
                <TabsList>
                  {REVIEWERS.map((r) => (
                    <TabsTrigger key={r.key} value={r.key} className={NO_UNDERLINE}>
                      {tr(r.label)}
                    </TabsTrigger>
                  ))}
                </TabsList>
              </Tabs>
            ) : undefined
          }
        >
          {TABS.map((t) => (
            <TabsContent key={t.key} value={t.key} className="space-y-2">
              {shown.filter((p) => p.status === t.key).length ? (
                shown
                  .filter((p) => p.status === t.key)
                  .map((pr) => (
                    <PrCard
                      key={pr.id}
                      pr={pr}
                      pageId={id}
                      project={view.nameOf(pr.projectId)}
                      repo={view.repoOf(pr.projectId, pr.repoId)}
                      base={baseOf(pr)}
                      sided={filter !== 'all'}
                    />
                  ))
              ) : (
                <Empty>
                  {tr(`prQueue.empty.${filter}`, { stage: tr(`prQueue.tabs.${t.key}`).toLowerCase() })}
                </Empty>
              )}
            </TabsContent>
          ))}
        </ChipTabs>
      )}
      <ReviewResultDialog
        inAddress
        resultId={result ?? null}
        onClose={() => navigate({ search: (s) => ({ ...s, result: undefined }), replace: true })}
      />
    </div>
  )
}

/**
 * "merge after #12": the open PRs of tickets this PR's ticket needs, which have to land first. Each
 * links to its PR on GitHub.
 */
function MergeAfter({ pr }: { pr: PrRow }) {
  const { t: tr } = useTranslation()
  if (!pr.mergeAfter.length) return null
  return (
    <Tip
      content={tr('prQueue.mergeAfterTip', {
        list: pr.mergeAfter
          .map((m) =>
            tr('prQueue.mergeAfterItem', { number: m.number, ticketId: m.ticketId, title: m.title }),
          )
          .join('\n'),
      })}
    >
      <span className="inline-flex items-center gap-1 rounded bg-amber-500/10 px-1.5 py-0.5 text-xs font-medium text-amber-700 dark:text-amber-400">
        <GitMerge className="size-3" />{' '}
        <Trans
          i18nKey="prQueue.mergeAfter"
          components={{
            refs: (
              <>
                {pr.mergeAfter.map((m, i) => (
                  <span key={`${m.repoId}:${m.number}`}>
                    {i > 0 && ', '}
                    {m.url ? (
                      <a href={m.url} target="_blank" rel="noreferrer" className="hover:underline">
                        #{m.number}
                      </a>
                    ) : (
                      `#${m.number}`
                    )}
                  </span>
                ))}
              </>
            ),
          }}
        />
      </span>
    </Tip>
  )
}

function PrCard({
  pr,
  pageId,
  project,
  repo,
  base,
  sided,
}: {
  pr: PrRow
  /** The queue it is shown in, as its address names it: a review result opens over that one. */
  pageId: string
  /** Its project's name, in a queue of several. */
  project: string | undefined
  /** Its repo's name, in a project of several. */
  repo: string | null
  /** The branch its repo merges into: a PR into another one says so. */
  base: string | undefined
  /** Whether the filter already says whose turn it is: the card then does not. */
  sided: boolean
}) {
  const projectId = String(pr.projectId)
  const { t: tr } = useTranslation()
  const qc = useQueryClient()
  const [holdOpen, setHoldOpen] = useState(false)
  const [note, setNote] = useState(pr.holdNote)
  const hold = useMutation({
    mutationFn: (v: { hold: boolean; holdNote: string }) => patch<PrRow>(`/api/prs/${pr.id}`, v),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['prs', projectId] })
      setHoldOpen(false)
    },
    onError: (err) => toast.error(errorMessage(err)),
  })
  return (
    // A link lands on it as #pr-<id>, below the top bar.
    <div
      id={`pr-${pr.id}`}
      className="scroll-mt-[calc(var(--ticket-header,4rem)+1rem)] rounded-lg border p-3"
    >
      {/* One text, the card's whole width: what follows a long title comes after its last word. */}
      <div className="space-x-2 [overflow-wrap:anywhere] [&>*]:align-middle">
        <Tip content={`${pr.headRef} → ${pr.baseRef} (${shortSha(pr.headSha)})`}>
          <a href={pr.url} target="_blank" rel="noreferrer" className="font-medium hover:underline">
            <span className="text-muted-foreground">#{pr.number}</span> {pr.title}
          </a>
        </Tip>
        <ExternalLink className="inline size-3 text-muted-foreground" />
        {repo && <Badge variant="secondary">{repo}</Badge>}
        <MergeAfter pr={pr} />
      </div>
      <div className="flex items-end justify-between gap-3">
        <div className="flex min-h-7 min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <RowProjectName name={project} />
          <span>{pr.author}</span>
          {pr.mergedAt ? (
            <Tip content={stamp(pr.mergedAt)}>
              <span>{tr('prQueue.merged', { when: ago(pr.mergedAt) })}</span>
            </Tip>
          ) : (
            <Tip content={tr('prQueue.updated', { when: stamp(pr.updatedAt) })}>
              <span>{ago(pr.updatedAt)}</span>
            </Tip>
          )}
          {base !== undefined && pr.baseRef !== base && <span className="font-mono">→ {pr.baseRef}</span>}
          {pr.myReview !== 'none' && pr.myReview !== 'pending' && (
            <span>
              {tr('prQueue.myReview', {
                state: MY_REVIEW[pr.myReview] ? tr(MY_REVIEW[pr.myReview]!) : pr.myReview.replace('_', ' '),
              })}
            </span>
          )}
          {!sided && (
            <span>
              {!pr.involvesMe
                ? tr('prQueue.notInvolvingYou')
                : pr.waitingOn === 'me'
                  ? tr('prQueue.forYourReview')
                  : tr('prQueue.yourPr')}
            </span>
          )}
          {pr.latestReview && (
            <Tip content={pr.latestReview.fresh ? tr('prQueue.reviewFresh') : tr('prQueue.reviewStale')}>
              <Link to="/projects/$id/prs" params={{ id: pageId }} search={{ result: pr.latestReview.id }}>
                <Badge
                  variant={pr.latestReview.fresh ? verdictTone(pr.latestReview.verdict) : 'outline'}
                  className={pr.latestReview.fresh ? '' : VERDICT_OUTDATED}
                >
                  {pr.latestReview.verdict}
                </Badge>
              </Link>
            </Tip>
          )}
          {pr.open && <PrState pr={pr} />}
          {/* The tickets it came from. The one Open ticket goes to is named only where the PR is called something else. */}
          {pr.tickets
            .filter((t) => t.id !== pr.ticket?.id || t.title !== pr.title)
            .map((t) => (
              <Link
                key={t.id}
                to="/projects/$id/features/$ticketId"
                params={{ id: projectId, ticketId: String(t.id) }}
                className="[overflow-wrap:anywhere] hover:text-foreground hover:underline"
              >
                {tr('prQueue.fromTicket', { id: t.id, title: t.title })}
              </Link>
            ))}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {pr.ticket && (
            <Tip content={tr('prQueue.openTicket')}>
              <Link
                to="/projects/$id/features/$ticketId"
                params={{ id: projectId, ticketId: String(pr.ticket.id) }}
                aria-label={named(tr('prQueue.openTicket'), `#${pr.number}`)}
                className={buttonVariants({ variant: 'ghost', size: 'icon-sm' })}
              >
                <Ticket />
              </Link>
            </Tip>
          )}
          {pr.hold ? (
            <Tip content={tr('prQueue.release')}>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={named(tr('prQueue.release'), `#${pr.number}`)}
                disabled={hold.isPending}
                onClick={() => hold.mutate({ hold: false, holdNote: '' })}
              >
                <PlayCircle />
              </Button>
            </Tip>
          ) : (
            // A merged PR has nothing left to wait for.
            pr.open && (
              <Tip content={tr('prQueue.holdConfirm')}>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={named(tr('prQueue.holdConfirm'), `#${pr.number}`)}
                  onClick={() => setHoldOpen(true)}
                >
                  <PauseCircle />
                </Button>
              </Tip>
            )
          )}
        </div>
      </div>
      {pr.hold && pr.holdNote && <p className="mt-1 text-sm">{pr.holdNote}</p>}
      <Dialog open={holdOpen} onOpenChange={setHoldOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{tr('prQueue.holdTitle', { number: pr.number })}</DialogTitle>
            <DialogDescription>{tr('prQueue.holdText')}</DialogDescription>
          </DialogHeader>
          <form
            className="contents"
            onKeyDownCapture={submitKey}
            onSubmit={(e) => {
              e.preventDefault()
              if (!hold.isPending) hold.mutate({ hold: true, holdNote: note })
            }}
          >
            <Textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={tr('prQueue.holdPlaceholder')}
              rows={3}
              autoFocus
            />
            <DialogFooter>
              <Button type="submit" disabled={hold.isPending}>
                {hold.isPending ? tr('postTools.saving') : tr('prQueue.holdConfirm')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  )
}
