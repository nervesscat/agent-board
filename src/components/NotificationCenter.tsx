import { RowProjectName } from '#/components/Scope'
import { Tip } from '#/components/ui/tooltip'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useParams } from '@tanstack/react-router'
import { AlarmClock, Bell, BellOff, CircleAlert, Info, TriangleAlert, X } from 'lucide-react'
import { type MouseEventHandler, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { shared } from '#/i18n'
import { InfoTip } from '#/components/InfoTip'
import { Markdown } from '#/components/Markdown'
import { Button, buttonVariants } from '#/components/ui/button'
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '#/components/ui/popover'
import { useFlip } from '#/lib/motion'
import { Progress } from '#/components/ui/progress'
import {
  type AlertTypeView,
  type AlertButton,
  type AlertSeverity,
  del,
  errorMessage,
  type FeedItem,
  get,
  post,
  put,
  type DeleteItem,
  type JobState,
  type NoticeCard,
  type TrackedCard,
} from '#/lib/api'
import { alertsByGroup, worstSeverity } from '#/lib/alerts'
import { alertGroupLabel, snoozeLabel } from '#/lib/alertText'
import { CLEANUP_DELETE_JOB, countsOf, deleteResults, keptItems } from '#/lib/cleanupResults'
import { formatNumber } from '#/lib/format'
import { escapeMarkdown } from '#/lib/markdownPlain'
import { type Listing, itemsOf } from '#/lib/combined'
import { usePending } from '#/lib/pending'
import { parseScope, projectsIn } from '#/lib/scope'
import { RowProject, useCurrentScope, useProjects } from '#/lib/project'
import { UNDO_MS } from '#/lib/undoable'
import { useRepeatGuard } from '#/lib/useRepeatGuard'
import { cn } from 'cn'

/**
 * The top bar's notifications: a bell with the number of things the human should see in the project the
 * page is in, and a panel listing them newest first. One feed (`/api/projects/:id/notifications`) carries
 * every kind: the board's own jobs (jobs.ts), the tracked requests and important notices agents opened
 * (agentCards.ts), and the alerts the board raises itself (alerts/). A tracked request and a notice say
 * which agent made them and trace a tracked one back to the human's own words ("You asked: …"); a
 * notice has no progress and no done or failed line. An alert has a severity mark, a "New" dot until it
 * has been seen, buttons, a snooze menu, a dismissal and a way to mute its kind in this project.
 *
 * The badge counts what is new, running or a notice, coloured by the worst severity among them. While
 * anything runs or a notice waits the feed is polled once a second; idle, every five seconds, so a new
 * alert reaches an open page without a reload. Opening the panel marks the alerts in it seen once it has
 * been open for a moment. A job or tracked card that ends while the panel is closed, a notice and a new
 * alert each raise one toast, so the human hears about it wherever they are. The panel is no place to
 * act on work: an item links to where it happened, and can be dismissed (or every finished thing
 * cleared) once it has been read.
 */

/** Longer than a glance: how long the panel is open before what it shows counts as seen. */
const SEEN_AFTER_MS = 1000
/** More alerts than this are listed under their group's heading. */
const GROUPED_FROM = 5

export function NotificationCenter() {
  const { t } = useTranslation()
  const projectId = useWatchedProject()

  const feedKey = ['notifications', projectId ?? null] as const
  const { data: projects } = useProjects()
  const watched = projectsIn(parseScope(projectId), projects ?? []).map((p) => p.id)
  const { data } = useQuery({
    queryKey: feedKey,
    queryFn: () => get<Listing<FeedItem>>(`/api/projects/${projectId}/notifications`),
    select: itemsOf<FeedItem>,
    enabled: Boolean(projectId),
    // One second while a job or tracked card runs or a notice waits; five seconds idle, so a new one
    // reaches an open page without a reload (well inside the half minute the panel promises).
    refetchInterval: (query) =>
      query.state.data &&
      itemsOf(query.state.data).some((item) => item.state === 'running' || item.source === 'notice')
        ? 1000
        : 5000,
  })

  const items = data ?? []
  const finished = items.filter(
    (item) => (item.source === 'job' || item.source === 'tracked') && item.state !== 'running',
  )
  const alerts = items.filter((item) => item.source === 'alert')
  // The badge: what is new, what runs and every notice not yet dismissed.
  const counted = items.filter((item) => item.isNew || item.state === 'running' || item.source === 'notice')
  const badge = counted.length
  const badgeSeverity = worstSeverity(counted.map((item) => item.severity))

  const [open, setOpen] = useState(false)
  const openRef = useRef(false)
  const changeOpen = (next: boolean) => {
    openRef.current = next
    setOpen(next)
  }

  // What the previous poll showed, per watched project, so an end or an arrival is told apart from what
  // was already there. The first read of a project only remembers: a job that finished before the page
  // opened is not news here. A job that first shows up in a later poll already over still counts as an
  // end, since its whole life can fit between two polls while another job keeps the poll going.
  const previous = useRef<{ projectId: string; states: Map<string, string>; keys: Set<string> } | null>(null)
  useEffect(() => {
    if (!data || !projectId) return
    const before = previous.current?.projectId === projectId ? previous.current : null
    previous.current = {
      projectId,
      states: new Map(data.filter((item) => item.state).map((item) => [item.key, item.state!])),
      keys: new Set(data.map((item) => item.key)),
    }
    if (!before || openRef.current) return
    for (const item of data) {
      if (item.source === 'notice') {
        if (!before.keys.has(item.key))
          toast(item.title, {
            description: item.card?.reason ? <Markdown inline>{item.card.reason}</Markdown> : undefined,
          })
        continue
      }
      if (item.source === 'alert') {
        if (before.keys.has(item.key) || !item.isNew) continue
        const options = {
          description: item.body ? <Markdown inline>{item.body}</Markdown> : undefined,
        }
        if (item.severity === 'problem') toast.error(item.title, options)
        else if (item.severity === 'warning') toast.warning(item.title, options)
        else toast(item.title, options)
        continue
      }
      // Absent from the previous poll means it started since: its end is news even when this is the
      // first poll to see it at all.
      const was = before.states.get(item.key) ?? 'running'
      if (was !== 'running' || item.state === 'running') continue
      if (item.source === 'job' && item.job) {
        const { job } = item
        if (job.state === 'failed')
          toast.error(shared.t('notifications.failed', { title: job.title }), {
            description: job.reason ? <Markdown inline>{job.reason}</Markdown> : undefined,
          })
        else {
          // The card's own line: a cleanup delete says what it did in counts, not the raw result.
          const summary = summaryOf(job)
          toast.success(
            summary
              ? shared.t('notifications.finishedWith', { title: job.title, summary })
              : shared.t('notifications.finished', { title: job.title }),
          )
        }
      } else if (item.card?.kind === 'tracked') {
        const { card } = item
        if (card.state === 'failed')
          toast.error(shared.t('notifications.failed', { title: card.title }), {
            description: card.reason ? <Markdown inline>{card.reason}</Markdown> : undefined,
          })
        else
          toast.success(shared.t('notifications.finished', { title: card.title }), {
            description: card.result ? <Markdown inline>{card.result}</Markdown> : undefined,
          })
      }
    }
  }, [data, projectId])

  const queryClient = useQueryClient()
  /** Resolves once the panel has been read again: what was pressed in it is busy until then. */
  const refresh = () => {
    // The Cleanup page follows the same jobs.
    void queryClient.invalidateQueries({ queryKey: ['jobs'] })
    return queryClient.invalidateQueries({ queryKey: feedKey })
  }
  const dismissItem = useMutation({
    mutationKey: ['notification-dismiss', projectId ?? null],
    mutationFn: (item: FeedItem) => dismiss(item, projectId),
    onSuccess: refresh,
    onError: (err) => toast.error(errorMessage(err)),
  })
  // Those on their way out fade at once and keep their place until they are gone, so a second click of a double
  // click does not land on the next one.
  const leaving = new Set(
    usePending<FeedItem | FeedItem[]>(['notification-dismiss', projectId ?? null])
      .flat()
      .map((item) => item.key),
  )
  const dismissOf = (item: FeedItem) => (leaving.has(item.key) ? null : () => dismissItem.mutate(item))
  // Clear finished: the board jobs and tracked cards that have ended. A notice and an alert stay.
  const clear = useMutation({
    mutationKey: ['notification-dismiss', projectId ?? null],
    mutationFn: (ended: FeedItem[]) => Promise.all(ended.map((item) => dismiss(item, projectId))),
    onSuccess: refresh,
    onError: (err) => toast.error(errorMessage(err)),
  })
  // A cleanup delete's kept items tried again: the same request as the page's, as a new job.
  const retry = useMutation({
    mutationFn: ({ projectId, items }: { projectId: number; items: DeleteItem[] }) =>
      post<JobState>(`/api/projects/${projectId}/cleanup/delete`, { items }),
    onSuccess: refresh,
    onError: (err) => toast.error(errorMessage(err)),
  })
  const snooze = useMutation({
    mutationFn: ({ item, ms }: { item: FeedItem; ms: number }) =>
      post(`/api/alerts/${item.id}/snooze`, { ms }),
    onSuccess: refresh,
    onError: (err) => toast.error(errorMessage(err)),
  })
  // `at` goes with it: the toast's Undo is pressed later, maybe on another project's page.
  const mute = useMutation({
    mutationFn: ({ at, type, muted }: { at: number[]; type: string; name: string; muted: boolean }) =>
      Promise.all(
        at.map(async (id) => {
          const url = `/api/projects/${id}/alert-mutes/${type}`
          if (!muted) return void (await del(url))
          // One of several may have it muted already: that is not this press's to undo.
          const had =
            at.length > 1 &&
            (await get<AlertTypeView[]>(`/api/projects/${id}/alert-types`)).some(
              (t) => t.type === type && t.muted,
            )
          if (had) return
          await put(url)
          return id
        }),
      ),
    onSuccess: (done, change) => {
      // One press hides every one of its kind here, and the next ones too.
      if (change.muted)
        toast.success(shared.t('notifications.muted', { name: change.name }), {
          description: shared.t('notifications.mutedWhere', {
            section: shared.t('notificationSettings.title'),
          }),
          duration: UNDO_MS,
          action: {
            label: shared.t('annotate.undo'),
            onClick: () =>
              mute.mutate({ ...change, at: done.filter((id) => id !== undefined), muted: false }),
          },
        })
      void queryClient.invalidateQueries({ queryKey: ['alert-types'] })
      return queryClient.invalidateQueries({ queryKey: ['notifications'] })
    },
    onError: (err) => toast.error(errorMessage(err)),
  })
  // The next card comes up under the pointer: a double click's second click must not mute its kind too.
  const oneMute = useRepeatGuard()
  const act = useMutation({
    mutationFn: ({ item, button }: { item: FeedItem; button: AlertButton }) =>
      post<{ ok: boolean; resolved: boolean; message: string | null }>(
        `/api/alerts/${item.id}/actions/${button.id}`,
      ),
    onSuccess: (answer) => {
      // Green only for what worked and finished the alert; a failure is red, and a step that worked
      // without finishing it (the agent was asked, the download started) is neutral.
      if (answer.message) {
        if (!answer.ok) toast.error(answer.message)
        else if (answer.resolved) toast.success(answer.message)
        else toast(answer.message)
      }
      return refresh()
    },
    onError: (err) => toast.error(errorMessage(err)),
  })

  // Open for a moment: what the panel shows now counts as seen. An alert that arrives while it is open
  // is marked a moment after it shows, in the same way.
  const unseen = alerts
    .filter((item) => item.isNew)
    .map((item) => item.id)
    .join(',')
  useEffect(() => {
    if (!open || !projectId || !unseen) return
    const timer = setTimeout(() => {
      // Each project's own; an alert about the board itself is in every one's.
      const of = new Set(alerts.filter((a) => a.isNew).map((a) => a.project?.id ?? watched[0] ?? projectId))
      Promise.all([...of].map((id) => post(`/api/projects/${id}/notifications/seen`)))
        .then(refresh)
        .catch(() => {})
    }, SEEN_AFTER_MS)
    return () => clearTimeout(timer)
    // refresh only reads the client and the project.
  }, [open, projectId, unseen])

  const grouped = alerts.length > GROUPED_FROM
  const plain = grouped ? items.filter((item) => item.source !== 'alert') : items
  // A row travels to its new place when one above it is dismissed or a new one arrives.
  const list = useRef<HTMLUListElement>(null)
  useFlip(list, items.map((item) => item.key).join(','))

  // A name in an item's words is one of its own project's agents.
  const view = (item: FeedItem) => (
    <RowProject key={item.key} value={item.project?.id}>
      {card(item)}
    </RowProject>
  )
  const card = (item: FeedItem) => {
    if (item.source === 'job' && item.job)
      return (
        <JobCard
          key={item.key}
          flip={item.key}
          project={item.project?.name}
          job={item.job}
          severity={item.severity}
          onDismiss={dismissOf(item)}
          onRetry={(kept) => retry.mutate({ projectId: item.job!.projectId, items: kept })}
          retrying={retry.isPending}
        />
      )
    if (item.source === 'notice' && item.card?.kind === 'notice')
      return (
        <NoticeCardView
          key={item.key}
          flip={item.key}
          project={item.project?.name}
          card={item.card}
          severity={item.severity}
          onDismiss={dismissOf(item)}
        />
      )
    if (item.source === 'tracked' && item.card?.kind === 'tracked')
      return (
        <TrackedCardView
          key={item.key}
          flip={item.key}
          project={item.project?.name}
          card={item.card}
          severity={item.severity}
          onDismiss={dismissOf(item)}
        />
      )
    return (
      <AlertCardView
        key={item.key}
        item={item}
        busy={act.isPending || snooze.isPending}
        onDismiss={dismissOf(item)}
        onSnooze={(ms) => snooze.mutate({ item, ms })}
        onMute={oneMute(() =>
          mute.mutate({
            // An alert about the board itself is every picked project's: it goes when none of them has it.
            at: item.project ? [item.project.id] : watched,
            type: item.type!,
            name: item.typeLabel ?? item.type!,
            muted: true,
          }),
        )}
        onAction={(button) => act.mutate({ item, button })}
      />
    )
  }

  return (
    <Popover open={open} onOpenChange={changeOpen}>
      <Tip content={t('notifications.title')}>
        <PopoverTrigger
          render={<Button variant="ghost" size="icon" className="relative shrink-0" />}
          aria-label={t('notifications.title')}
        >
          <Bell />
          {badge > 0 && (
            <span
              data-severity={badgeSeverity}
              className={`absolute -top-0.5 -right-0.5 flex min-w-4 items-center justify-center rounded-full px-1 text-[10px] leading-4 font-medium tabular-nums ${BADGE_CLASS[badgeSeverity]}`}
            >
              {badge}
            </span>
          )}
        </PopoverTrigger>
      </Tip>
      <PopoverContent
        align="end"
        positionMethod="fixed"
        className="max-h-(--available-height) w-80 max-w-[calc(100vw-2rem)] gap-0 overflow-y-auto p-0"
      >
        <div className="flex items-center gap-2 border-b px-3 py-2">
          <PopoverTitle className="text-sm font-medium">{t('notifications.title')}</PopoverTitle>
          {finished.length > 0 && (
            <Button
              variant="ghost"
              size="sm"
              className="ml-auto h-7 px-2 text-xs"
              disabled={clear.isPending}
              onClick={() => clear.mutate(finished)}
            >
              {t('notifications.clearFinished')}
            </Button>
          )}
        </div>
        {items.length === 0 ? (
          <p className="px-3 py-6 text-center text-sm text-muted-foreground">{t('notifications.empty')}</p>
        ) : (
          <ul
            ref={list}
            className="max-h-[min(70vh,32rem)] divide-y overflow-y-auto [&>li:has([data-leaving])>*]:opacity-50"
          >
            {plain.map(view)}
            {grouped &&
              alertsByGroup(alerts).flatMap(({ group, alerts: inGroup }) => [
                <li
                  key={`group-${group}`}
                  role="presentation"
                  className="bg-muted/50 px-3 py-1 text-[11px] font-medium tracking-wide text-muted-foreground uppercase"
                >
                  {alertGroupLabel(group)}
                </li>,
                ...inGroup.map(view),
              ])}
          </ul>
        )}
      </PopoverContent>
    </Popover>
  )
}

const BADGE_CLASS: Record<AlertSeverity, string> = {
  info: 'bg-primary text-primary-foreground',
  warning: 'bg-amber-500 text-amber-950 dark:bg-amber-400',
  problem: 'bg-destructive text-white dark:bg-red-500',
}

/** Dismisses one item: an alert stays a row (so a dismissal is remembered), a job or card is deleted. */
function dismiss(item: FeedItem, projectId: string | undefined) {
  if (item.source === 'alert') return post(`/api/alerts/${item.id}/dismiss`)
  if (item.source === 'job') return del(`/api/jobs/${item.id}`)
  return del(`/api/projects/${item.project?.id ?? projectId}/agent-cards/${item.id}`)
}

/**
 * What the bar watches: the page's own project or projects, else what this browser last picked, so leaving a
 * project's pages for Home does not silently stop following a job there.
 */
function useWatchedProject() {
  const { id } = useParams({ strict: false }) as { id?: string }
  const remembered = useCurrentScope()
  return id ?? remembered
}

function CardTitle({ card }: { card: { title: string; href: string | null } }) {
  if (!card.href)
    return <span className="min-w-0 flex-1 text-sm font-medium wrap-anywhere">{card.title}</span>
  // A board path stays inside the board's router; an absolute URL opens outside it.
  if (card.href.startsWith('/'))
    return (
      <Link
        to={card.href as never}
        className="min-w-0 flex-1 text-sm font-medium wrap-anywhere hover:underline"
      >
        {card.title}
      </Link>
    )
  return (
    <a
      href={card.href}
      target="_blank"
      rel="noreferrer"
      className="min-w-0 flex-1 text-sm font-medium wrap-anywhere hover:underline"
    >
      {card.title}
    </a>
  )
}

/** `onDismiss` is null once it was pressed, until its row is gone. */
type OnDismiss = (() => void) | null

function Dismiss({ label, onDismiss }: { label: string; onDismiss: OnDismiss }) {
  const { t } = useTranslation()
  return (
    <Tip content={t('notifications.dismiss', { label })} hoverOnly>
      <Button
        variant="ghost"
        size="icon"
        className="-my-1 size-6 shrink-0"
        aria-label={t('notifications.dismiss', { label })}
        disabled={onDismiss === null}
        data-leaving={onDismiss === null || undefined}
        onClick={onDismiss ?? undefined}
      >
        <X className="size-3.5" />
      </Button>
    </Tip>
  )
}

function JobCard({
  job,
  severity,
  flip,
  project,
  onDismiss,
  onRetry,
  retrying,
}: {
  job: JobState
  severity: AlertSeverity
  /** The item's key: its row travels when the list changes order (useFlip). */
  flip: string
  onDismiss: OnDismiss
  /** Whose it is, when the bell watches several projects. */
  project: string | undefined
  onRetry: (items: DeleteItem[]) => void
  retrying: boolean
}) {
  const { t } = useTranslation()
  // A cleanup delete that kept something offers the same retry as the page: only those items again.
  const kept =
    job.kind === CLEANUP_DELETE_JOB && job.state === 'succeeded'
      ? keptItems(deleteResults(job.result) ?? [])
      : []
  return (
    <li data-flip={flip} className="flex flex-col gap-1.5 p-3">
      <RowProjectName name={project} />
      <div className="flex items-start gap-1">
        <SeverityMark severity={severity} />
        {job.href ? (
          <Link
            to={job.href as never}
            className="min-w-0 flex-1 text-sm font-medium wrap-anywhere hover:underline"
          >
            {job.title}
          </Link>
        ) : (
          <span className="min-w-0 flex-1 text-sm font-medium wrap-anywhere">{job.title}</span>
        )}
        <Dismiss label={job.title} onDismiss={onDismiss} />
      </div>
      {/* Done says it all; a job that failed still shows how far it got. */}
      {job.state !== 'succeeded' && (
        <Progress
          value={job.done}
          max={Math.max(1, job.total)}
          getAriaValueText={(formatted) => t('notifications.of', { done: formatted, total: job.total })}
          className="gap-1.5"
        >
          <span className="ml-auto text-xs text-muted-foreground tabular-nums">
            {t('notifications.of', { done: job.done, total: job.total })}
          </span>
        </Progress>
      )}
      {job.state === 'running' ? (
        <p className="text-xs text-muted-foreground" aria-live="polite">
          <Markdown inline>{job.step ?? t('notifications.starting')}</Markdown>
        </p>
      ) : (
        <p
          role="status"
          className={
            job.state === 'failed'
              ? 'text-xs break-words text-destructive'
              : 'text-xs break-words text-emerald-700 dark:text-emerald-400'
          }
        >
          {job.state === 'failed' ? (
            <Markdown inline>
              {t('notifications.trackedFailed', { reason: job.reason ?? t('notifications.noReason') })}
            </Markdown>
          ) : (
            <Markdown inline>
              {t('notifications.succeeded') + (summaryOf(job) ? ` · ${summaryOf(job)}` : '')}
            </Markdown>
          )}
        </p>
      )}
      {kept.length > 0 && (
        <Button
          variant="outline"
          size="sm"
          className="self-start"
          disabled={retrying}
          onClick={() => onRetry(kept)}
        >
          {t('notifications.retryKept')}
        </Button>
      )}
    </li>
  )
}

/** A tracked request: who asked it, the human's own words, progress if it has a total, and its end. */
function TrackedCardView({
  card,
  severity,
  flip,
  project,
  onDismiss,
}: {
  card: TrackedCard
  severity: AlertSeverity
  /** The item's key: its row travels when the list changes order (useFlip). */
  flip: string
  onDismiss: OnDismiss
  /** Whose it is, when the bell watches several projects. */
  project: string | undefined
}) {
  const { t } = useTranslation()
  return (
    <li data-flip={flip} className="flex flex-col gap-1.5 p-3">
      <RowProjectName name={project} />
      <div className="flex items-start gap-1">
        <SeverityMark severity={severity} />
        <CardTitle card={card} />
        <Dismiss label={card.title} onDismiss={onDismiss} />
      </div>
      <p className="text-xs break-words text-muted-foreground">
        <Markdown inline>
          {t('notifications.youAsked', { actor: escapeMarkdown(card.actor), request: card.request })}
        </Markdown>
      </p>
      {card.total > 0 && card.state !== 'succeeded' && (
        <Progress
          value={card.done}
          max={card.total}
          getAriaValueText={(formatted) => t('notifications.of', { done: formatted, total: card.total })}
          className="gap-1.5"
        >
          <span className="ml-auto text-xs text-muted-foreground tabular-nums">
            {t('notifications.of', { done: card.done, total: card.total })}
          </span>
        </Progress>
      )}
      {card.state === 'running' ? (
        <>
          <p className="text-xs text-muted-foreground" aria-live="polite">
            <Markdown inline>{card.step ?? t('notifications.starting')}</Markdown>
          </p>
          {card.stale && (
            <p className="text-xs text-amber-700 dark:text-amber-400">
              {t('notifications.stale', { since: since(card.updatedAt) })}
            </p>
          )}
        </>
      ) : (
        <p
          role="status"
          className={
            card.state === 'failed'
              ? 'text-xs break-words text-destructive'
              : 'text-xs break-words text-emerald-700 dark:text-emerald-400'
          }
        >
          {card.state === 'failed' ? (
            <Markdown inline>
              {t('notifications.trackedFailed', {
                reason: card.reason ?? t('notifications.noReason'),
              })}
            </Markdown>
          ) : (
            <Markdown inline>
              {t('notifications.succeeded') + (card.result ? ` · ${card.result}` : '')}
            </Markdown>
          )}
        </p>
      )}
    </li>
  )
}

/** An important notice: its body, why it could not wait behind the icon, and no progress at all. */
function NoticeCardView({
  card,
  severity,
  flip,
  project,
  onDismiss,
}: {
  card: NoticeCard
  severity: AlertSeverity
  /** The item's key: its row travels when the list changes order (useFlip). */
  flip: string
  onDismiss: OnDismiss
  /** Whose it is, when the bell watches several projects. */
  project: string | undefined
}) {
  const { t } = useTranslation()
  return (
    <li data-flip={flip} className="flex flex-col gap-1.5 p-3">
      <RowProjectName name={project} />
      <div className="flex items-start gap-1">
        <SeverityMark severity={severity} />
        <CardTitle card={card} />
        <Dismiss label={card.title} onDismiss={onDismiss} />
      </div>
      <p className="text-xs break-words text-muted-foreground">
        {card.actor} · <Markdown inline>{card.body}</Markdown>{' '}
        <InfoTip
          label={t('infoTip.about', { name: card.title })}
          text={<Markdown inline>{t('notifications.cannotWait', { reason: card.reason })}</Markdown>}
          className="align-middle"
        />
      </p>
    </li>
  )
}

const MARK: Record<AlertSeverity, { Icon: typeof Info; className: string }> = {
  info: { Icon: Info, className: 'text-sky-700 dark:text-sky-400' },
  warning: { Icon: TriangleAlert, className: 'text-amber-700 dark:text-amber-400' },
  problem: { Icon: CircleAlert, className: 'text-red-700 dark:text-red-400' },
}

/** The severity of an item: an icon whose shape, not only its colour, tells the three apart. */
function SeverityMark({ severity }: { severity: AlertSeverity }) {
  const { t } = useTranslation()
  const { Icon, className } = MARK[severity]
  return (
    <Icon
      role="img"
      aria-label={t(`notifications.severity.${severity}`)}
      className={`mt-0.5 size-3.5 shrink-0 ${className}`}
    />
  )
}

/** An alert: its severity, a New dot until seen, its words, its buttons, and snooze, dismiss and mute. */
function AlertCardView({
  item,
  busy,
  onDismiss,
  onSnooze,
  onMute,
  onAction,
}: {
  item: FeedItem
  busy: boolean
  onDismiss: OnDismiss
  onSnooze: (ms: number) => void
  onMute: MouseEventHandler
  onAction: (button: AlertButton) => void
}) {
  const { t } = useTranslation()
  const [snoozing, setSnoozing] = useState(false)
  return (
    <li data-severity={item.severity} data-flip={item.key} className="flex flex-col gap-1.5 p-3">
      <RowProjectName name={item.project?.name} />
      <div className="flex items-start gap-1">
        <SeverityMark severity={item.severity} />
        {item.isNew && (
          <span
            data-testid="new-dot"
            className="mt-1.5 size-2 shrink-0 rounded-full bg-sky-600 dark:bg-sky-400"
          >
            <span className="sr-only">{t('notifications.new')}</span>
          </span>
        )}
        <span className="min-w-0 flex-1 text-sm font-medium wrap-anywhere">{item.title}</span>
        {item.dismissible && <Dismiss label={item.title} onDismiss={onDismiss} />}
      </div>
      {item.body && (
        <p className="text-xs break-words text-muted-foreground">
          <Markdown inline>{item.body}</Markdown>
        </p>
      )}
      {item.details && item.details.length > 0 && (
        <div className="flex flex-col gap-0.5 text-xs text-muted-foreground">
          {item.details.map((line, at) => (
            <p key={at} className="break-words">
              <Markdown inline>{line}</Markdown>
            </p>
          ))}
        </div>
      )}
      {/* What to do about it, then what to do with the alert itself: snooze it, or mute its kind. */}
      <div className="flex items-end gap-1.5">
        <div className="flex min-w-0 flex-1 flex-wrap gap-1.5">
          {item.buttons.map((button) => (
            <AlertButtonView key={button.id} button={button} busy={busy} onAction={onAction} />
          ))}
        </div>
        {item.snoozeOptions.length > 0 && (
          <Tip content={t('notifications.snooze')}>
            <Button
              variant="ghost"
              size="icon-sm"
              className="text-muted-foreground"
              aria-label={t('notifications.snooze')}
              aria-expanded={snoozing}
              onClick={() => setSnoozing(!snoozing)}
            >
              <AlarmClock />
            </Button>
          </Tip>
        )}
        {item.mutable && (
          <Tip content={t('notifications.mute')}>
            <Button
              variant="ghost"
              size="icon-sm"
              className="text-muted-foreground"
              aria-label={t('notifications.mute')}
              onClick={onMute}
            >
              <BellOff />
            </Button>
          </Tip>
        )}
      </div>
      {snoozing && (
        <div role="group" aria-label={t('notifications.snoozeFor')} className="flex flex-wrap gap-1.5">
          {item.snoozeOptions.map((ms) => (
            <Button
              key={ms}
              variant="outline"
              size="sm"
              className="h-6 px-2 text-xs"
              onClick={() => onSnooze(ms)}
            >
              {snoozeLabel(ms)}
            </Button>
          ))}
        </div>
      )}
    </li>
  )
}

function AlertButtonView({
  button,
  busy,
  onAction,
}: {
  button: AlertButton
  busy: boolean
  onAction: (button: AlertButton) => void
}) {
  const { t } = useTranslation()
  const once = useRepeatGuard()
  if (button.kind === 'link') {
    const className = cn(buttonVariants({ variant: button.primary ? 'default' : 'outline', size: 'sm' }))
    // A board path stays inside the board's router; an absolute URL opens outside it.
    return button.href.startsWith('/') ? (
      <Link to={button.href as never} className={className}>
        {button.label}
      </Link>
    ) : (
      <a
        href={button.href}
        target="_blank"
        rel="noreferrer"
        // A repeat within a second (a double click, or Enter pressed again) would open a second window.
        onClick={once()}
        className={className}
      >
        {button.label}
      </a>
    )
  }
  if (button.kind === 'copy')
    return (
      <Button
        variant="outline"
        size="sm"
        onClick={() =>
          navigator.clipboard.writeText(button.text).then(
            () => toast.success(t('notifications.copied')),
            () => toast.error(t('notifications.copyFailed')),
          )
        }
      >
        {button.label}
      </Button>
    )
  return (
    <Button
      variant={button.primary ? 'default' : 'outline'}
      size="sm"
      disabled={busy}
      onClick={() => onAction(button)}
    >
      {button.label}
    </Button>
  )
}

/**
 * How a job's result reads in its card: `result.summary` when the caller shaped one, a cleanup delete's
 * counts (`3 deleted, 1 kept`) from the items it answered, else the result as compact JSON.
 */
function summaryOf(job: JobState): string | null {
  const result = job.result
  if (result === null || result === undefined) return null
  if (typeof result === 'string') return result
  if (typeof result === 'object' && 'summary' in result) {
    const summary = (result as { summary?: unknown }).summary
    if (typeof summary === 'string') return summary
  }
  const items = job.kind === CLEANUP_DELETE_JOB ? deleteResults(result) : null
  if (items) return countsOf(items).text
  try {
    return JSON.stringify(result)
  } catch {
    return null
  }
}

/** How long ago `at` was: `12 s`, `2.4 min`, `7.1 h`, `3 d`. The stale marker says it. */
function since(at: string): string {
  return duration(Date.now() - Date.parse(at))
}

function duration(ms: number): string {
  const seconds = Math.max(0, ms) / 1000
  const one = { minimumFractionDigits: 1, maximumFractionDigits: 1 }
  if (seconds < 10) return shared.t('notifications.unit.s', { value: formatNumber(seconds, one) })
  if (seconds < 60) return shared.t('notifications.unit.s', { value: Math.round(seconds) })
  const minutes = seconds / 60
  if (minutes < 10) return shared.t('notifications.unit.min', { value: formatNumber(minutes, one) })
  if (minutes < 60) return shared.t('notifications.unit.min', { value: Math.round(minutes) })
  const hours = minutes / 60
  if (hours < 10) return shared.t('notifications.unit.h', { value: formatNumber(hours, one) })
  if (hours < 24) return shared.t('notifications.unit.h', { value: Math.round(hours) })
  return shared.t('notifications.unit.d', { value: Math.round(hours / 24) })
}
