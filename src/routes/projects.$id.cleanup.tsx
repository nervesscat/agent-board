import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { Copy, Paperclip, RefreshCw, X } from 'lucide-react'
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import {
  CleanupCard,
  GithubParts,
  KeptParts,
  PendingParts,
  RetryButton,
  Row,
  type RowView,
  whyText,
} from '#/components/CleanupRows'
import { Empty } from '#/components/Empty'
import { LoadFailed } from '#/components/LoadProblem'
import { PAGE_TITLE } from '#/components/PageTitle'
import { TitleTip } from '#/components/TitleTip'
import { DelayedLoading } from '#/components/Loading'
import { RefreshButton } from '#/components/RefreshButton'
import { leftOutText, ScopeErrors } from '#/components/Scope'
import { TrashIcon } from '#/components/TrashIcon'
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
import { Button } from '#/components/ui/button'
import { Checkbox } from '#/components/ui/checkbox'
import { Progress } from '#/components/ui/progress'
import { Skeleton } from '#/components/ui/skeleton'
import { Tip } from '#/components/ui/tooltip'
import { useDelayedFlag } from '#/lib/useDelayedFlag'
import {
  del,
  errorMessage,
  get,
  post,
  type CleanupReport,
  type DeleteItem,
  type DeleteResult,
  type JobState,
} from '#/lib/api'
import {
  asksNoMore,
  cardsOf,
  goesOnGithub,
  githubItem,
  type GithubRow,
  itemKey,
  type KeptRow,
  type PendingRow,
  ticketItem,
} from '#/lib/cleanupCards'
import { CLEANUP_DELETE_JOB, countsOf, deleteResults } from '#/lib/cleanupResults'
import { copyText } from '#/lib/copyText'
import { fileSize } from '#/lib/format'
import { headOf, isCombined } from '#/lib/combined'
import { useScopeView } from '#/lib/scopeView'
import { stageOf } from '#/lib/stages'

export const Route = createFileRoute('/projects/$id/cleanup')({ component: Cleanup })

/** A row the human may delete, of either of the first two cards, with the request it makes. */
type Offer = { key: string; item: DeleteItem } & (
  | { card: 'pending'; row: PendingRow }
  | { card: 'github'; row: GithubRow }
)
/** A row of the third card: what stays, or an offer whose delete stopped. */
type Stayed =
  | { key: string; kept: KeptRow }
  | { key: string; offer: Offer; result: DeleteResult }
  /** One whose row is gone since, with what brings back the part that went. */
  | { key: string; left: DeleteResult }

const pendingOffer = (row: PendingRow): Offer => {
  const item = ticketItem(row)
  return { key: itemKey(item), item, card: 'pending', row }
}
const githubOffer = (row: GithubRow): Offer => {
  const item = githubItem(row)
  return { key: itemKey(item), item, card: 'github', row }
}

/** The offer again, with the PR its delete found open on a branch: the dialog then says it closes. */
function withPr(offer: Offer, result: DeleteResult): Offer {
  if (result.why?.key !== 'prAppeared') return offer
  const { number, name, repoId } = result.why.with as { number: number; name: string; repoId: number }
  const add = <B extends PendingRow['branches'][number]>(b: B): B =>
    b.name !== name || b.repo?.id !== repoId || b.openPrs.some((pr) => pr.number === number)
      ? b
      : { ...b, openPrs: [...b.openPrs, { number, url: '' }] }
  return offer.card === 'pending'
    ? pendingOffer({ ...offer.row, branches: offer.row.branches.map(add) })
    : githubOffer({ ...offer.row, branch: add(offer.row.branch) })
}

/** What this page's deletes answered, of a finished job; null for an agent's or one still running. */
const answersOf = (job: JobState) => {
  const results = job.kind === CLEANUP_DELETE_JOB ? deleteResults(job.result) : null
  return results?.some((r) => r.kind === 'ticket' || r.kind === 'github') ? results : null
}

function Cleanup() {
  const { t: tr } = useTranslation()
  const { id } = Route.useParams()
  const view = useScopeView(id)
  const queryClient = useQueryClient()
  const full = useQuery({
    queryKey: ['cleanup', id],
    queryFn: () => get<CleanupReport>(`/api/projects/${id}/cleanup`),
  })
  const { isFetching, refetch, error } = full
  // Working out what is merged takes git work for each branch: over several projects, minutes the first time.
  // Their rows come at once from a read without it, and nothing can be deleted until the answer is there.
  const combined = isCombined(id)
  const quick = useQuery({
    queryKey: ['cleanup', id, 'quick'],
    queryFn: () => get<CleanupReport>(`/api/projects/${id}/cleanup?reach=0`),
    enabled: combined && !full.data,
  })
  const unchecked = !full.data && !!quick.data
  const data = full.data ?? quick.data
  const isLoading = !data && (full.isLoading || quick.isLoading)
  const head = headOf(data)
  // A refresh that is quick, or one that keeps the rows, shows no spinner.
  const spinning = useDelayedFlag(isFetching)
  const uploads = data?.uploads
  const [confirmSweep, setConfirmSweep] = useState(false)
  const sweep = useMutation({
    mutationFn: () => del<{ deleted: number; bytes: number; failed: number }>('/api/uploads/unattached'),
    onSuccess: (r) => {
      if (r.failed) toast.error(tr('cleanup.sweep.partial', { count: r.deleted, failed: r.failed }))
      else toast.success(tr('cleanup.sweep.done', { count: r.deleted, size: fileSize(r.bytes) }))
      void refetch()
    },
    onError: (err) => toast.error(errorMessage(err)),
  })

  // The project whose deletes are followed: this one, or of several the one a row was deleted in last.
  const [runIn, setRunIn] = useState<string | null>(null)
  const jobsOf = combined ? runIn : id
  const jobs = useQuery({
    queryKey: ['jobs', jobsOf],
    queryFn: () => get<JobState[]>(`/api/projects/${jobsOf}/jobs`),
    enabled: !!jobsOf,
    // Twice a second while one runs, so a short deletion is followed as it lands.
    refetchInterval: (query) =>
      query.state.data?.some((job) => job.kind === CLEANUP_DELETE_JOB && job.state === 'running')
        ? 500
        : false,
  })
  const remove = useMutation({
    mutationFn: ({ projectId, items }: { projectId: number; items: DeleteItem[] }) =>
      post<JobState>(`/api/projects/${projectId}/cleanup/delete`, { items }),
    onSuccess: (job, { projectId }) => {
      const key = ['jobs', String(projectId)]
      setRunIn(String(projectId))
      // In the list at once, so its progress shows before the next read of it.
      queryClient.setQueryData<JobState[]>(key, (list) => [
        job,
        ...(list ?? []).filter((j) => j.id !== job.id),
      ])
      void queryClient.invalidateQueries({ queryKey: key })
    },
    onError: (err) => toast.error(errorMessage(err)),
  })
  const deletions = useMemo(
    () => (jobs.data ?? []).filter((job) => job.kind === CLEANUP_DELETE_JOB),
    [jobs.data],
  )
  const running = deletions.find((job) => job.state === 'running') ?? null
  const last = deletions.find((job) => job.state === 'failed' || answersOf(job)) ?? null
  /** The jobs seen running here: their end is told once, and the report read again. */
  const following = useRef(new Set<number>())
  useEffect(() => {
    for (const job of deletions) {
      if (job.state === 'running') {
        following.current.add(job.id)
        continue
      }
      if (!following.current.delete(job.id)) continue
      if (job.state === 'succeeded') {
        const counts = countsOf(deleteResults(job.result) ?? [])
        if (counts.kept) toast.error(tr('cleanup.toast.keptSee', { counts: counts.text }))
        else toast.success(counts.text)
      } else
        toast.error(
          tr('cleanup.toast.jobFailed', {
            title: job.title,
            reason: job.reason ?? tr('cleanup.noReasonGiven'),
          }),
        )
      void refetch()
    }
    // Dismissed from the top bar while it ran: nothing left to follow, and the report is read again.
    for (const job of following.current)
      if (jobs.data && !deletions.some((d) => d.id === job)) {
        following.current.delete(job)
        void refetch()
      }
  }, [deletions, jobs.data, refetch, tr])
  const dismiss = useMutation({
    mutationFn: () =>
      Promise.all(
        deletions.filter((j) => j.state === 'failed' || answersOf(j)).map((j) => del(`/api/jobs/${j.id}`)),
      ),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['jobs'] })
      void queryClient.invalidateQueries({ queryKey: ['notifications'] })
    },
    onError: (err) => toast.error(errorMessage(err)),
  })

  const cards = useMemo(() => cardsOf(data ?? { tickets: [], untracked: [] }), [data])
  // One that stopped is in the third card until it goes, whatever became of the job that ran it.
  const answers = new Map((data?.stopped ?? []).map((r) => [itemKey(r), r]))
  const offers = [...cards.pending.map(pendingOffer), ...cards.github.map(githubOffer)]
  const stopped = (o: Offer) => answers.get(o.key) ?? null
  const pending = offers.filter((o) => o.card === 'pending' && !stopped(o))
  const github = offers.filter((o) => o.card === 'github' && !stopped(o))
  const stayed: Stayed[] = [
    ...offers.flatMap((offer) => {
      const result = stopped(offer)
      return result ? [{ key: offer.key, offer: withPr(offer, result), result }] : []
    }),
    ...[...answers].flatMap(([key, left]) =>
      left.restore.length && !offers.some((o) => o.key === key) ? [{ key, left }] : [],
    ),
    ...cards.kept.map((kept) => ({ key: kept.id, kept })),
  ]

  const ticketOf = (r: DeleteResult) => data?.tickets.find((t) => t.id === r.ticketId) ?? null

  const [asking, setAsking] = useState<{ offers: Offer[]; leftOut: number } | null>(null)
  /** The rows with a warning the human ticked, for Delete all. */
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set())
  const send = (chosen: Offer[]) =>
    remove.mutate({ projectId: chosen[0]!.row.ticket.projectId, items: chosen.map((o) => o.item) })
  const off = data?.deleteOff ?? null
  const busy = remove.isPending || !!running
  /** Whether a row's controls are there: not before what is merged is known. */
  const acts = !unchecked

  const rowView: RowView = {
    // The stage a ticket was closed in, when it is not a Done one: that is where nearly all of them are.
    closedAs: (t) => {
      const stages = view.stagesOf(t.projectId)
      const stage = stages.length ? stageOf(stages, t.status) : null
      return stage && stage.kind !== 'done' ? stage.name : ''
    },
    nameOf: (projectId) => view.nameOf(projectId),
    hostOf: (b) => (data?.repos.find((r) => r.id === b.repo?.id)?.github === false ? 'origin' : 'GitHub'),
  }
  const hosts = new Set(github.map((o) => (o.card === 'github' ? rowView.hostOf(o.row.branch) : '')))
  const host = hosts.size === 1 ? [...hosts][0]! : 'GitHub'

  const offerRow = (o: Offer, warned: boolean) => {
    const { ticket, warnings } = o.row
    const name = o.card === 'github' ? o.row.branch.name : `#${ticket.id}`
    const label = tr(o.card === 'github' ? 'cleanup.deleteBranch' : 'cleanup.deleteOne', { name })
    return (
      <Row
        key={o.key}
        data-row={o.key}
        ticket={ticket}
        projectId={ticket.projectId}
        view={rowView}
        before={
          warned &&
          (warnings.length ? (
            <Tip content={tr('cleanup.include', { name })}>
              <Checkbox
                className="mt-0.5"
                aria-label={tr('cleanup.include', { name })}
                checked={ticked.has(o.key)}
                disabled={!!off}
                onCheckedChange={(on) =>
                  setTicked((was) => {
                    const next = new Set(was)
                    if (on) next.add(o.key)
                    else next.delete(o.key)
                    return next
                  })
                }
              />
            </Tip>
          ) : (
            <span aria-hidden className="size-4 shrink-0" />
          ))
        }
        action={
          acts && (
            <Tip content={label}>
              <Button
                variant="ghost"
                size="icon-sm"
                className="shrink-0 max-sm:size-11"
                aria-label={label}
                disabled={!!off || busy}
                onClick={() => setAsking({ offers: [o], leftOut: 0 })}
              >
                <TrashIcon />
              </Button>
            </Tip>
          )
        }
      >
        <Parts offer={o} view={rowView} />
      </Row>
    )
  }
  /** One of the first two cards. Its Delete all takes the rows with no warning, and the ones ticked. */
  const offerCard = (heading: string, about: string, items: Offer[]) => {
    if (!items.length) return null
    // What cannot be undone is not done to several projects at once, nor before what is merged is known.
    const bulk = acts && !combined
    const chosen = items.filter((o) => !o.row.warnings.length || ticked.has(o.key))
    const warned = bulk && items.some((o) => o.row.warnings.length)
    return (
      <CleanupCard
        heading={heading}
        about={about}
        items={items}
        action={
          bulk &&
          chosen.length > 0 && (
            <Button
              variant="outline"
              size="sm"
              disabled={!!off || busy}
              onClick={() => setAsking({ offers: chosen, leftOut: items.length - chosen.length })}
            >
              <TrashIcon data-icon="inline-start" /> {tr('cleanup.deleteAll', { n: chosen.length })}
            </Button>
          )
        }
      >
        {(o) => offerRow(o, warned)}
      </CleanupCard>
    )
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-1.5">
          <TitleTip
            as="h1"
            heading={tr('cleanup.title')}
            about={
              <>
                <Trans i18nKey="cleanup.agentsNote" components={{ tool: <span className="font-mono" /> }} />
                {/* One icon beside the title: a second one that looks the same says nothing about which is which. */}
                {head && head.leftOut.length > 0 && (
                  <span className="mt-1.5 block">{leftOutText(head, tr)}</span>
                )}
              </>
            }
            className={PAGE_TITLE}
          />
        </div>
        <RefreshButton busy={isFetching} spinning={spinning} onClick={() => void refetch()} />
      </div>
      {error && !data && <LoadFailed error={error} />}
      {error && data && <p className="text-sm text-destructive">{errorMessage(error)}</p>}
      <ScopeErrors head={head} />
      {combined && full.isLoading && (
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <RefreshCw aria-hidden className="size-4 shrink-0 animate-spin" />
          {tr('cleanup.checking')}
        </p>
      )}
      {off && (
        <p className="rounded-lg border bg-muted/40 p-3 text-sm">
          {tr('cleanup.deleteOff', { reason: off })}
        </p>
      )}
      {data?.repos
        .filter((r) => r.error)
        .map((r) => (
          <p key={r.id} className="text-sm text-destructive">
            {tr('cleanup.repoError', { name: r.name, error: r.error })}
          </p>
        ))}
      {running ? (
        <Running job={running} />
      ) : (
        last && (
          <LastDeletion
            job={last}
            // Of every delete still listed: a Retry does not take away what the one before offered.
            answers={deletions.flatMap((job) => answersOf(job) ?? [])}
            // What stopped and still has a row says why there; one whose row is gone says it here.
            unlisted={(answersOf(last) ?? []).filter(
              (r) =>
                !r.ok &&
                !full.isFetching &&
                !answers.has(itemKey(r)) &&
                !offers.some((o) => o.key === itemKey(r)),
            )}
            onClose={() => dismiss.mutate()}
          />
        )
      )}
      {isLoading ? (
        <DelayedLoading label={tr('loading.cleanup')}>
          <div aria-hidden className="space-y-1.5">
            <Skeleton className="h-5 w-32" />
            <div className="space-y-2">
              {Array.from({ length: 4 }, (_, i) => (
                <div key={i} className="flex items-center gap-3 rounded-lg border p-3">
                  <div className="min-w-0 flex-1 space-y-2">
                    <Skeleton className="h-4 w-1/2" />
                    <Skeleton className="h-3 w-1/3" />
                  </div>
                  <Skeleton className="h-7 w-20" />
                </div>
              ))}
            </div>
          </div>
        </DelayedLoading>
      ) : (
        <>
          {data && !offers.length && !head?.errors.length && !data.repos.some((r) => r.error) && (
            <Empty>{tr('cleanup.empty')}</Empty>
          )}
          {offerCard(tr('cleanup.pending.title'), tr('cleanup.pending.about'), pending)}
          {offerCard(tr('cleanup.github.title', { host }), tr('cleanup.github.about', { host }), github)}
          {stayed.length > 0 && (
            <CleanupCard heading={tr('cleanup.kept.title')} about={tr('cleanup.kept.about')} items={stayed}>
              {(s) =>
                'kept' in s ? (
                  <Row
                    key={s.key}
                    data-row={s.key}
                    ticket={s.kept.ticket}
                    projectId={s.kept.projectId}
                    view={rowView}
                    action={
                      s.kept.why.key === 'owner' && (
                        <CopyAll
                          label={tr('cleanup.trust')}
                          commands={[`git config --global --add safe.directory '${s.kept.why.with!.path}'`]}
                        />
                      )
                    }
                  >
                    <KeptParts row={s.kept} view={rowView} />
                  </Row>
                ) : 'left' in s ? (
                  <Row
                    key={s.key}
                    data-row={s.key}
                    ticket={ticketOf(s.left)}
                    projectId={ticketOf(s.left)?.projectId ?? Number(id)}
                    view={rowView}
                    action={<CopyAll commands={s.left.restore} />}
                  >
                    <p className="font-mono text-xs break-words">
                      {ticketOf(s.left) ? s.left.branch : `#${s.left.ticketId} ${s.left.branch}`}
                    </p>
                    <Reason result={s.left} />
                  </Row>
                ) : (
                  <Row
                    key={s.key}
                    data-row={s.key}
                    ticket={s.offer.row.ticket}
                    projectId={s.offer.row.ticket.projectId}
                    view={rowView}
                    action={
                      <div className="flex shrink-0">
                        {s.result.restore.length > 0 && <CopyAll commands={s.result.restore} />}
                        {acts && (
                          <RetryButton
                            pending={!!off || busy}
                            // Only what is left, already agreed to: no second question. Anything more is asked.
                            onClick={() =>
                              asksNoMore(s.result, s.offer.item)
                                ? send([s.offer])
                                : setAsking({ offers: [s.offer], leftOut: 0 })
                            }
                          />
                        )}
                      </div>
                    }
                  >
                    <Parts offer={s.offer} view={rowView} />
                    <Reason result={s.result} />
                  </Row>
                )
              }
            </CleanupCard>
          )}
        </>
      )}
      <ConfirmDelete
        asking={asking}
        view={rowView}
        host={host}
        onClose={() => setAsking(null)}
        onConfirm={(chosen) => {
          setAsking(null)
          setTicked(new Set())
          send(chosen)
        }}
      />
      {!!uploads?.count && (
        <section className="space-y-1.5">
          <TitleTip
            heading={tr('cleanup.uploads.title')}
            about={tr('cleanup.uploads.intro')}
            className="text-sm font-medium"
          />
          <div className="flex items-center gap-2 rounded-lg border p-3 text-sm">
            <Paperclip className="size-4 shrink-0 text-muted-foreground" />
            <span className="flex-1">
              {tr('cleanup.uploads.summary', { count: uploads.count, size: fileSize(uploads.bytes) })}
            </span>
            <AlertDialog open={confirmSweep} onOpenChange={setConfirmSweep}>
              <AlertDialogTrigger render={<Button variant="outline" size="sm" disabled={sweep.isPending} />}>
                {tr('cleanup.uploads.deleteNow')}
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>{tr('cleanup.uploads.confirmTitle')}</AlertDialogTitle>
                  <AlertDialogDescription>
                    {tr('cleanup.uploads.confirmText', {
                      count: uploads.count,
                      size: fileSize(uploads.bytes),
                    })}
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>{tr('common.cancel')}</AlertDialogCancel>
                  <AlertDialogAction
                    variant="destructive"
                    onClick={() => {
                      setConfirmSweep(false)
                      sweep.mutate()
                    }}
                  >
                    {tr('cleanup.delete')}
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </div>
        </section>
      )}
    </div>
  )
}

const Parts = ({ offer, view }: { offer: Offer; view: RowView }) =>
  offer.card === 'pending' ? (
    <PendingParts row={offer.row} view={view} />
  ) : (
    <GithubParts row={offer.row} view={view} />
  )

/** Why a delete stopped, in the page's language where the board has the words. */
function Reason({ result: r }: { result: DeleteResult }) {
  const { t: tr } = useTranslation()
  return (
    <p data-outcome={r.outcome} className="text-xs break-words text-destructive">
      {r.why ? whyText(r.why, tr) : r.reason || tr('cleanup.noReasonGiven')}
    </p>
  )
}

/** The rows exactly as they will go; nothing is sent until the button is pressed. */
function ConfirmDelete({
  asking,
  view,
  host,
  onClose,
  onConfirm,
}: {
  asking: { offers: Offer[]; leftOut: number } | null
  view: RowView
  host: string
  onClose: () => void
  onConfirm: (offers: Offer[]) => void
}) {
  const { t: tr } = useTranslation()
  // The last one asked about, so the words stay while the dialog leaves.
  const [shown, setShown] = useState(asking)
  if (asking && asking !== shown) setShown(asking)
  const offers = shown?.offers ?? []
  const count = offers.length
  const only = count === 1 ? offers[0]! : null
  const there = offers[0]?.card === 'github'
  const branches = offers.flatMap((o) => (o.card === 'pending' ? o.row.branches : [o.row.branch]))
  const trees = offers.flatMap((o) => (o.card === 'pending' ? o.row.worktrees : []))
  const facts: ReactNode[] = [
    ...(branches.some(goesOnGithub) ? [tr('cleanup.confirm.everyone', { host })] : []),
    ...(trees.length ? [tr('cleanup.confirm.folders')] : []),
    ...(trees.some((w) => w.changes) ? [tr('cleanup.confirm.onlyCopy')] : []),
    ...(shown?.leftOut ? [tr('cleanup.confirm.leftOut', { count: shown.leftOut })] : []),
  ]
  return (
    <AlertDialog open={!!asking} onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent className="data-[size=default]:sm:max-w-2xl">
        <AlertDialogHeader>
          <AlertDialogTitle>
            {there
              ? tr('cleanup.confirm.github', { count, host })
              : only
                ? tr('cleanup.confirm.one', { id: only.row.ticket.id })
                : tr('cleanup.confirm.many', { count })}
          </AlertDialogTitle>
          <AlertDialogDescription render={<div />} className="space-y-1">
            {facts.length ? facts.map((f, i) => <p key={i}>{f}</p>) : <p>{tr('cleanup.confirm.entries')}</p>}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <ul
          aria-label={tr('cleanup.toDelete')}
          tabIndex={0}
          className="max-h-[50vh] min-w-0 divide-y overflow-y-auto rounded-md border px-3 py-2.5 text-left focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
        >
          {offers.map((o) => (
            <Row key={o.key} ticket={o.row.ticket} projectId={o.row.ticket.projectId} view={view}>
              <Parts offer={o} view={view} />
            </Row>
          ))}
        </ul>
        <AlertDialogFooter>
          <AlertDialogCancel>{tr('common.cancel')}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={() => asking && onConfirm(asking.offers)}>
            {tr('cleanup.delete')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/** Copies commands: the ones that bring back what went, unless `label` says another. */
function CopyAll({ commands, label }: { commands: string[]; label?: string }) {
  const { t: tr } = useTranslation()
  const name = label ?? tr('cleanup.results.copyAll')
  return (
    <Tip content={name}>
      <Button
        variant="ghost"
        size="icon-sm"
        className="max-sm:size-11"
        aria-label={name}
        onClick={() => void copyText(commands.join('\n'))}
      >
        <Copy />
      </Button>
    </Tip>
  )
}

/** A delete under way: how far it is, and what it did last. */
function Running({ job }: { job: JobState }) {
  const { t: tr } = useTranslation()
  return (
    <section aria-label={tr('cleanup.progress.label')} className="space-y-1.5 rounded-lg border p-3">
      <Progress
        value={job.done}
        max={Math.max(1, job.total)}
        getAriaValueText={(formatted) => tr('cleanup.progress.of', { done: formatted, total: job.total })}
        className="gap-1.5"
      >
        <span className="text-xs font-medium">{job.title}</span>
        <span className="ml-auto text-xs text-muted-foreground tabular-nums">
          {tr('cleanup.progress.of', { done: job.done, total: job.total })}
        </span>
      </Progress>
      <p className="text-xs break-words text-muted-foreground" aria-live="polite">
        {job.step ?? tr('cleanup.progress.starting')}
      </p>
    </section>
  )
}

/** What the last delete did, with the commands that bring it back. */
function LastDeletion({
  job,
  answers,
  unlisted,
  onClose,
}: {
  job: JobState
  answers: DeleteResult[]
  unlisted: DeleteResult[]
  onClose: () => void
}) {
  const { t: tr } = useTranslation()
  const results = answersOf(job) ?? []
  // Newest first, and a row once: its later answer has the commands of the ones before.
  const latest = new Map<string, DeleteResult>()
  for (const r of answers) if (!latest.has(itemKey(r))) latest.set(itemKey(r), r)
  const back = [...latest.values()].filter((r) => r.restore.length)
  const commands = back.flatMap((r) => r.restore)
  return (
    <section aria-label={tr('cleanup.results.label')} className="space-y-2 rounded-lg border p-3 text-xs">
      <div className="flex items-center justify-between gap-2">
        <p role="status" className={job.state === 'failed' ? 'text-destructive' : 'font-medium'}>
          {job.state === 'failed'
            ? tr('cleanup.toast.jobFailed', {
                title: job.title,
                reason: job.reason ?? tr('cleanup.noReasonGiven'),
              })
            : countsOf(results).text}
        </p>
        <div className="flex shrink-0 items-center gap-1">
          {commands.length > 1 && <CopyAll commands={commands} />}
          <Tip content={tr('cleanup.results.dismiss')} hoverOnly>
            <Button
              variant="ghost"
              size="icon-sm"
              className="max-sm:size-11"
              aria-label={tr('cleanup.results.dismiss')}
              onClick={onClose}
            >
              <X />
            </Button>
          </Tip>
        </div>
      </div>
      {unlisted.map((r) => (
        <div key={itemKey(r)} className="flex flex-wrap gap-x-2">
          <span className="text-muted-foreground">#{r.ticketId}</span>
          <Reason result={r} />
        </div>
      ))}
      {back.length > 0 && (
        <div className="space-y-1.5">
          <h2 className="text-muted-foreground">{tr('cleanup.results.bringBack')}</h2>
          <ul className="max-h-64 space-y-1.5 overflow-y-auto">
            {back.map((r) => (
              <li key={itemKey(r)} data-outcome={r.outcome} className="flex min-w-0 gap-2">
                <span className="shrink-0 py-1 text-muted-foreground">#{r.ticketId}</span>
                <div className="min-w-0 flex-1 space-y-1">
                  {r.restore.map((cmd) => (
                    <div key={cmd} className="flex items-center gap-2 rounded bg-muted/40 px-2 py-1">
                      <code className="min-w-0 flex-1 overflow-x-auto font-mono whitespace-nowrap">
                        {cmd}
                      </code>
                      <Tip content={tr('cleanup.copyCommand', { command: cmd })}>
                        <button
                          type="button"
                          aria-label={tr('cleanup.copyCommand', { command: cmd })}
                          onClick={() => void copyText(cmd)}
                          className="relative shrink-0 text-muted-foreground after:absolute after:-inset-2 hover:text-foreground"
                        >
                          <Copy className="size-3.5" />
                        </button>
                      </Tip>
                    </div>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}
