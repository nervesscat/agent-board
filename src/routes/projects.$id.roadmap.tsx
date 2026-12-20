import { useQuery } from '@tanstack/react-query'
import { Link, createFileRoute } from '@tanstack/react-router'
import { Check, ChevronDown } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'

import { Actor } from '#/components/Actor'
import { ChipTabs } from '#/components/Chips'
import { DelayedLoading } from '#/components/Loading'
import { Markdown } from '#/components/Markdown'
import { Empty } from '#/components/Empty'
import { Skeleton } from '#/components/ui/skeleton'
import { Tip } from '#/components/ui/tooltip'
import { WorkLine, WorkSummary } from '#/components/WorkStatus'
import { WorkTimelineBar, hasWork } from '#/components/WorkTimeline'
import { currentLocale } from '#/i18n'
import { errorMessage, get, type ProjectWork, type RoadmapTicket } from '#/lib/api'
import { type Step, type StepGroup, type StepState, stepCounts, timeline } from '#/lib/roadmap'
import { stallStage } from '#/lib/activityTimeline'
import { useStages } from '#/lib/project'
import { remember, useRestoreRemembered } from '#/lib/remembered'
import { STAGE_DOT, type StageLike, stageBadge, stageOf } from '#/lib/stages'
import { WINDOW_CHOICES, type WindowChoice, parseWindowChoice, windowFor } from '#/lib/roadmapWindow'
import { useMounted, useNow, useServerOffset } from '#/lib/useNow'
import { onServerClock } from '#/lib/workStatus'
import type { Window } from '#/lib/timelineRows'

const FILTERS = ['all', 'blocked', 'review'] as const
type Filter = (typeof FILTERS)[number]

// ?show= is the filter picked: every ticket, those with something blocked, or those in review. The one
// picked is remembered per project, for a visit whose URL names none (all is written out, so it holds too).
// ?window= is the time axis every row shares: today, the last 24 h or 7 d, or fit the rows. Absent: the default.
export const Route = createFileRoute('/projects/$id/roadmap')({
  component: Roadmap,
  validateSearch: z.object({
    show: z.enum(FILTERS).optional().catch(undefined),
    window: z
      .unknown()
      .optional()
      .transform((raw) => {
        const choice = parseWindowChoice(raw)
        return choice === 'default' ? undefined : choice
      }),
  }),
})

type Lane = RoadmapTicket['lanes'][number]
/** A ticket or a lane as the view draws it: its stage and its timeline worked out. */
/** `stall` is the stage a stall names when it is not the project's first active one (see stallStage). */
type RoadmapItem = { row: RoadmapTicket | Lane; stage: StageLike; stall: string | null; groups: StepGroup[] }

const hasState = (b: RoadmapItem, state: StepState) =>
  b.groups.some((g) => g.steps.some((s) => s.state === state))
const isBlocked = (b: RoadmapItem) => b.stage.kind === 'blocked' || hasState(b, 'blocked')

function Roadmap() {
  const { t: tr } = useTranslation()
  const { id } = Route.useParams()
  const { show: pickedShow, window: windowParam } = Route.useSearch()
  const navigate = Route.useNavigate()
  const show = pickedShow ?? 'all'
  const showKey = `roadmap.show.${id}`
  const showFilter = (v: Filter) => navigate({ search: (prev) => ({ ...prev, show: v }), replace: true })
  useRestoreRemembered(showKey, pickedShow, FILTERS, showFilter)
  const stages = useStages(id)
  const browserNow = useNow(15_000)
  // The axis's end is the clock: drawn only after mount, so the server render and the first client render agree.
  const mounted = useMounted()
  const { data, isLoading, error } = useQuery({
    queryKey: ['roadmap', id],
    queryFn: () => get<RoadmapTicket[]>(`/api/projects/${id}/roadmap`),
    refetchInterval: 10_000,
  })
  const { data: work, isPending: workPending } = useQuery({
    queryKey: ['work', id],
    queryFn: () => get<ProjectWork>(`/api/projects/${id}/work`),
    refetchInterval: 10_000,
  })
  // The axis ends at the server's now, so a span the server stamped is drawn to its real end.
  const now = onServerClock(browserNow, useServerOffset(work?.now))
  const item = (row: RoadmapTicket | Lane): RoadmapItem => ({
    row,
    stage: stageOf(stages, row.status),
    stall: stallStage(stages, row.status),
    groups: timeline(row.tasks),
  })
  const tickets = (data ?? []).map((t) => ({ ...item(t), lanes: t.lanes.map(item) }))
  const blocked = tickets.filter((t) => isBlocked(t) || t.lanes.some(isBlocked))
  const review = tickets.filter((t) => t.stage.kind === 'review')
  const shown = show === 'blocked' ? blocked : show === 'review' ? review : tickets
  const every = tickets.flatMap((t) => [t, ...t.lanes])
  // An en dash, not a 0, until the tickets are known.
  const n = (count: number) => (isLoading ? '–' : count)
  // The one time axis for every row shown: computed here, from the shown rows' work, and ending now.
  const range = windowFor(
    parseWindowChoice(windowParam),
    shown.flatMap((t) => [t.row, ...t.lanes.map((l) => l.row)]),
    now,
  )
  // The chart takes the window as ISO times; every row's track uses this same one.
  const timeWindow: Window = {
    start: new Date(range.start).toISOString(),
    end: new Date(range.end).toISOString(),
  }
  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">{tr('roadmap.title')}</h1>
          <p className="text-sm text-muted-foreground">{tr('roadmap.subtitle')}</p>
        </div>
        <ChipTabs
          chips={[
            { key: 'all', label: tr('roadmap.filter.all'), count: n(tickets.length) },
            { key: 'blocked', label: tr('roadmap.filter.blocked'), count: n(blocked.length) },
            { key: 'review', label: tr('roadmap.filter.review'), count: n(review.length) },
          ]}
          value={show}
          onChange={(v: Filter) => {
            showFilter(v)
            remember(showKey, v)
          }}
          // A long translation wraps onto a second row instead of widening the page.
          listClassName="max-w-full max-sm:flex-wrap max-sm:group-data-horizontal/tabs:h-auto"
        />
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted-foreground">
        <span>{tr('roadmap.timeAxis')}</span>
        <ChipTabs<WindowChoice | ''>
          chips={WINDOW_CHOICES.map((key) => ({ key, label: tr(`roadmap.window.${key}`) }))}
          value={windowParam ?? ''}
          onChange={(v) =>
            navigate({ search: (prev) => ({ ...prev, window: v || undefined }), replace: true })
          }
          listClassName="max-w-full max-sm:flex-wrap max-sm:group-data-horizontal/tabs:h-auto"
        />
        {mounted && (
          <span>
            {tr('roadmap.range', {
              start: new Date(range.start).toLocaleString(currentLocale(), {
                dateStyle: 'short',
                timeStyle: 'short',
              }),
            })}
          </span>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2 text-xs text-muted-foreground">
        <div className="flex flex-wrap gap-4">
          <Stat n={n(tickets.length)} label={tr('roadmap.stat.tickets', { count: tickets.length })} />
          <Stat
            n={n(every.length - tickets.length)}
            label={tr('roadmap.stat.lanes', { count: every.length - tickets.length })}
          />
          <Stat n={n(every.filter((b) => hasState(b, 'now')).length)} label={tr('roadmap.stat.workingNow')} />
          <Stat n={n(every.filter(isBlocked).length)} label={tr('roadmap.stat.blocked')} amber />
          <Stat n={n(review.length)} label={tr('roadmap.stat.inReview')} />
          <Stat
            n={n(every.filter((b) => b.row.work.stalled).length)}
            label={tr('roadmap.stat.noWord')}
            amber
          />
        </div>
      </div>
      {work && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span>{tr('roadmap.projectWork')}</span>
          <WorkSummary totals={work.totals} />
        </div>
      )}
      {error ? (
        <p className="text-sm text-destructive">{errorMessage(error)}</p>
      ) : isLoading ? (
        <DelayedLoading label={tr('loading.roadmap')}>
          <div className="overflow-hidden rounded-lg border bg-card" aria-hidden>
            <div className="hidden h-8 items-center gap-6 border-b px-5 md:flex md:pl-[316px]">
              {Array.from({ length: 5 }, (_, i) => (
                <Skeleton key={i} className="h-3 w-12" />
              ))}
            </div>
            {Array.from({ length: 4 }, (_, i) => (
              <div
                key={i}
                className="grid grid-cols-1 border-b last:border-b-0 md:grid-cols-[300px_minmax(0,1fr)]"
              >
                <div className="space-y-2 px-4 py-3.5 md:border-r">
                  <Skeleton className="h-4 w-2/3" />
                  <Skeleton className="h-3 w-1/2" />
                </div>
                <div className="space-y-2 px-5 py-3.5">
                  <Skeleton className="h-4 w-full" />
                  <Skeleton className="h-3 w-3/4" />
                </div>
              </div>
            ))}
          </div>
        </DelayedLoading>
      ) : shown.length === 0 ? (
        <Empty>
          {show === 'all'
            ? tr('roadmap.empty.all')
            : show === 'blocked'
              ? tr('roadmap.empty.blocked')
              : tr('roadmap.empty.review')}
        </Empty>
      ) : (
        <div
          className="overflow-hidden rounded-lg border bg-card"
          data-testid="roadmap"
          aria-busy={workPending || undefined}
        >
          {shown.map((t) => (
            <TicketRows
              key={t.row.id}
              projectId={id}
              ticket={t}
              lanes={t.lanes}
              timeWindow={timeWindow}
              windowKey={windowParam ?? 'default'}
            />
          ))}
        </div>
      )}
    </div>
  )
}

function Stat({ n, label, amber = false }: { n: number | string; label: string; amber?: boolean }) {
  return (
    <span>
      <b
        className={`font-semibold tabular-nums ${amber && typeof n === 'number' && n ? 'text-amber-700 dark:text-amber-400' : 'text-foreground'}`}
      >
        {n}
      </b>{' '}
      {label}
    </span>
  )
}

/**
 * Whether a ticket's lanes are shown on the Roadmap. They are shown until one is folded, and the folds
 * are kept per project for this tab (sessionStorage): Back and a reload keep them, a new visit opens them.
 */
function useLanesOpen(projectId: string, ticketId: number): [boolean, (open: boolean) => void] {
  const key = `roadmap.folded.${projectId}`
  // Read after mount, as the server has no storage: until then every ticket's lanes show.
  const [folded, setFolded] = useState<number[]>([])
  useEffect(() => {
    try {
      const saved: unknown = JSON.parse(sessionStorage.getItem(key) ?? '[]')
      setFolded(Array.isArray(saved) ? saved.filter((x): x is number => typeof x === 'number') : [])
    } catch {
      setFolded([])
    }
  }, [key])
  const set = (open: boolean) => {
    // Read the stored folds now: every row holds its own copy, and a row's copy would drop the others' folds.
    let saved: unknown = []
    try {
      saved = JSON.parse(sessionStorage.getItem(key) ?? '[]')
    } catch {}
    const current = Array.isArray(saved) ? saved.filter((x): x is number => typeof x === 'number') : []
    const next = current.filter((x) => x !== ticketId)
    const value = open ? next : [...next, ticketId]
    setFolded(value)
    try {
      sessionStorage.setItem(key, JSON.stringify(value))
    } catch {}
  }
  return [!folded.includes(ticketId), set]
}

/** One ticket's row and, under it, a thinner row per lane; the lanes fold away. */
function TicketRows({
  projectId,
  ticket,
  lanes,
  timeWindow,
  windowKey,
}: {
  projectId: string
  ticket: RoadmapItem
  lanes: RoadmapItem[]
  timeWindow: Window
  windowKey: string
}) {
  const { t: tr } = useTranslation()
  const [open, setOpen] = useLanesOpen(projectId, ticket.row.id)
  return (
    <section className="border-b last:border-b-0" aria-label={`#${ticket.row.id} ${ticket.row.title}`}>
      <Row projectId={projectId} item={ticket} timeWindow={timeWindow} windowKey={windowKey}>
        {lanes.length > 0 && (
          <button
            type="button"
            className="inline-flex items-center gap-1 hover:text-foreground"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            <ChevronDown className={`size-3 transition-transform ${open ? '' : '-rotate-90'}`} />
            {tr('roadmap.lanes', { count: lanes.length })}
          </button>
        )}
      </Row>
      {open &&
        lanes.map((lane, i) => (
          <Row
            key={lane.row.id}
            projectId={projectId}
            item={lane}
            timeWindow={timeWindow}
            windowKey={windowKey}
            lane={{ depth: 'depth' in lane.row ? lane.row.depth : 0, last: i === lanes.length - 1 }}
          />
        ))}
    </section>
  )
}

function Row({
  projectId,
  item,
  lane,
  timeWindow,
  windowKey,
  children,
}: {
  projectId: string
  item: RoadmapItem
  /** Set on a lane's row: how deep it sits under the ticket, and whether it is the last one. */
  lane?: { depth: number; last: boolean }
  /** The one axis every row shares. */
  timeWindow: Window
  /** The window choice from the URL ('default' when absent): changing it re-anchors the bar. */
  windowKey: string
  children?: React.ReactNode
}) {
  const { t: tr } = useTranslation()
  const { row, stage, groups } = item
  const { done, total } = stepCounts(groups)
  const indent = lane ? 40 + lane.depth * 14 : 16
  return (
    <div
      className={`grid grid-cols-1 md:grid-cols-[300px_minmax(0,1fr)] ${lane ? 'max-md:ml-4 max-md:border-l-2' : ''}`}
    >
      <div
        className={`relative flex min-w-0 flex-col justify-center pr-4 md:border-r ${lane ? 'py-2' : 'py-3.5'}`}
        style={{ paddingLeft: indent }}
      >
        {lane && (
          <LaneLink spine={indent - 20} last={lane.last} dot={STAGE_DOT[stage.color] ?? STAGE_DOT.gray} />
        )}
        <Link
          to="/projects/$id/features/$ticketId"
          params={{ id: projectId, ticketId: String(row.id) }}
          className="flex min-w-0 items-baseline gap-2 hover:underline"
        >
          <span className="shrink-0 font-mono text-xs text-muted-foreground">#{row.id}</span>
          <Tip content={row.title}>
            <span className={`line-clamp-2 min-w-0 ${lane ? 'text-[13px]' : 'font-medium'}`}>
              {row.title}
            </span>
          </Tip>
        </Link>
        <div
          className={`flex flex-wrap items-center gap-2 text-xs text-muted-foreground ${lane ? 'mt-1' : 'mt-1.5'}`}
        >
          {row.assignee ? (
            <Actor name={row.assignee} className="font-normal" />
          ) : (
            <span>{tr('roadmap.unassigned')}</span>
          )}
          <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${stageBadge(stage)}`}>
            {stage.name}
          </span>
          <WorkLine timeline={row.work} stage={item.stall} detail />
          {children}
          {total > 0 && (
            <Tip content={tr('roadmap.progress', { done, total })}>
              <span className="ml-auto inline-flex items-center gap-1.5">
                <span className="h-1 w-11 overflow-hidden rounded-full bg-muted">
                  <span
                    className="block h-full rounded-full bg-muted-foreground"
                    style={{ width: `${(100 * done) / total}%` }}
                  />
                </span>
                <span className="font-mono tabular-nums">
                  {done}/{total}
                </span>
              </span>
            </Tip>
          )}
        </div>
      </div>
      <div className="min-w-0">
        <div className="md:hidden">
          <Steps groups={groups} />
        </div>
        <div className="hidden md:block">
          <Track groups={groups} lane={Boolean(lane)} />
        </div>
        <div
          role="group"
          className={`space-y-1 px-5 ${lane ? 'pb-2' : 'pb-3'}`}
          aria-label={tr('roadmap.workTimeline')}
        >
          {/* Keyed on the choice, not the times: a new choice re-anchors a live track at now; the ticking end does not. */}
          <WorkTimelineBar
            key={windowKey}
            timeline={row.work}
            compact={Boolean(lane)}
            window={timeWindow}
            reports={{ projectId: Number(projectId), ticketId: row.id }}
          />
          {hasWork(row.work) && <WorkSummary totals={row.work.totals} />}
        </div>
      </div>
    </div>
  )
}

/** The tasks left to right; it scrolls sideways, starting with the current step in view. */
function Track({ groups, lane }: { groups: StepGroup[]; lane: boolean }) {
  const { t: tr } = useTranslation()
  const ref = useRef<HTMLDivElement>(null)
  const key = groups.map((g) => g.steps.map((s) => `${s.id}:${s.state}`).join()).join('|')
  useEffect(() => {
    const track = ref.current
    const current = track?.querySelector<HTMLElement>('[data-state="now"], [data-state="blocked"]')
    if (track && current)
      track.scrollLeft = Math.max(0, current.offsetLeft - track.clientWidth / 2 + current.offsetWidth / 2)
  }, [key])
  if (!groups.length)
    return (
      <div className="flex items-center px-5 py-3 text-xs text-muted-foreground">{tr('roadmap.noTasks')}</div>
    )
  let index = 0
  return (
    <div
      ref={ref}
      className={`scroll-rail relative flex items-start overflow-x-auto overscroll-x-contain ${lane ? 'px-5 pt-5 pb-2' : 'px-5 pt-6.5 pb-3'}`}
    >
      {groups.map((g) => {
        const steps = (
          <ol className="flex shrink-0 items-start">
            {g.steps.map((s) => (
              <StepItem key={s.id} step={s} first={index++ === 0} lane={lane} />
            ))}
          </ol>
        )
        if (!g.caption) return <div key={g.steps[0]!.id}>{steps}</div>
        const groupDone = g.steps.filter((s) => s.state === 'done').length
        return (
          <div key={`g${g.steps[0]!.id}`} className="flex shrink-0 flex-col">
            {steps}
            <div className="relative mx-2.5 mt-2 border-t border-muted-foreground/30 pt-0.5 text-center text-[10.5px] tracking-wide text-muted-foreground before:absolute before:-top-[5px] before:left-0 before:h-[5px] before:border-l before:border-muted-foreground/30 after:absolute after:-top-[5px] after:right-0 after:h-[5px] after:border-l after:border-muted-foreground/30">
              {g.caption} · {groupDone}/{g.steps.length}
            </div>
          </div>
        )
      })}
    </div>
  )
}

/** The same tasks as `Track`, stacked on a phone: a status dot, the step, its state and a reason. */
function Steps({ groups }: { groups: StepGroup[] }) {
  const { t: tr } = useTranslation()
  if (!groups.length)
    return <div className="px-5 py-3 text-xs text-muted-foreground">{tr('roadmap.noTasks')}</div>
  return (
    <div className="space-y-3 px-5 py-3" aria-label={tr('roadmap.tasks')}>
      {groups.map((g) => (
        <div key={g.steps[0]!.id}>
          {g.caption && (
            <div className="mb-1 text-[10.5px] tracking-wide text-muted-foreground uppercase">
              {g.caption}
            </div>
          )}
          <ol className="space-y-2">
            {g.steps.map((s) => (
              <li key={s.id} className="flex items-start gap-2.5">
                <Dot state={s.state} small />
                <div className="min-w-0 flex-1">
                  <div className={`text-sm leading-snug ${LABEL[s.state]}`}>{s.text}</div>
                  {s.state === 'blocked' && s.blockedReason && (
                    <div className="mt-0.5 text-[11px] leading-tight break-words text-amber-700 dark:text-amber-300">
                      <Markdown inline>{s.blockedReason}</Markdown>
                    </div>
                  )}
                </div>
                <span className="shrink-0 text-[10.5px] tracking-wide text-muted-foreground uppercase">
                  {tr(`roadmap.step.${s.state}`)}
                </span>
              </li>
            ))}
          </ol>
        </div>
      ))}
    </div>
  )
}

/**
 * The tree line from a ticket down to its lane: a soft spine that curves into a small node on the
 * lane's title line (11px above the head's middle), the node in the lane's stage colour; the spine
 * carries on past every lane but the last.
 */
function LaneLink({ spine, last, dot }: { spine: number; last: boolean; dot: string }) {
  const line = 'border-muted-foreground/30'
  return (
    <span aria-hidden className="max-md:hidden">
      <span
        className={`absolute top-0 bottom-[calc(50%+11px)] w-2.5 rounded-bl-[10px] border-b border-l ${line}`}
        style={{ left: spine }}
      />
      {!last && (
        <span className={`absolute top-[calc(50%-11px)] bottom-0 border-l ${line}`} style={{ left: spine }} />
      )}
      <span
        className={`absolute top-[calc(50%-11px)] size-1.5 -translate-y-1/2 rounded-full ring-[3px] ring-card ${dot}`}
        style={{ left: spine + 10 }}
      />
    </span>
  )
}

const FLAG: Partial<Record<StepState, string>> = {
  now: 'text-brand bg-brand/12',
  next: 'text-muted-foreground bg-muted',
  blocked: 'text-amber-700 bg-amber-500/20 dark:text-amber-300 dark:bg-amber-400/15',
}
const LABEL: Record<StepState, string> = {
  done: 'text-muted-foreground',
  now: 'font-semibold text-foreground',
  next: 'text-foreground',
  later: 'text-muted-foreground/70',
  blocked: 'font-medium text-amber-700 dark:text-amber-300',
}

function StepItem({ step, first, lane }: { step: Step; first: boolean; lane: boolean }) {
  const { t: tr } = useTranslation()
  // The line into a step is solid up to where the ticket is, dashed after.
  const reached = step.state === 'done' || step.state === 'now' || step.state === 'blocked'
  const tip =
    step.blocked && step.blockedReason ? (
      <span>
        {step.text}: <Markdown inline>{step.blockedReason}</Markdown>
      </span>
    ) : (
      step.text
    )
  return (
    <Tip content={tip} interactive>
      <li
        data-state={step.state}
        className={`relative flex shrink-0 flex-col items-center ${lane ? 'w-[84px]' : 'w-[92px]'}`}
      >
        {!first && (
          <span
            aria-hidden
            className={`absolute right-[calc(50%+12px)] left-[calc(-50%+12px)] ${lane ? 'top-[7px] border-t-[1.5px]' : 'top-[9px] border-t-2'} ${reached ? 'border-muted-foreground' : 'border-dashed border-muted-foreground/30'}`}
          />
        )}
        {FLAG[step.state] && (
          <span
            className={`absolute rounded-full px-1.5 font-semibold tracking-wider whitespace-nowrap uppercase ${lane ? '-top-[17px] text-[9.5px] leading-[13px]' : '-top-[19px] text-[10px] leading-[15px]'} ${FLAG[step.state]}`}
          >
            {tr(`roadmap.step.${step.state}`)}
          </span>
        )}
        <Dot state={step.state} small={lane} />
        <span
          className={`mt-1.5 line-clamp-2 text-center leading-tight ${lane ? 'max-w-20 text-[11.5px]' : 'max-w-[88px] text-xs'} ${LABEL[step.state]}`}
        >
          {step.text}
        </span>
        {step.state === 'blocked' && step.blockedReason && (
          <span className="mt-0.5 max-w-[88px] text-center text-[11px] leading-tight break-words text-amber-700 dark:text-amber-300">
            <Markdown inline>{step.blockedReason}</Markdown>
          </span>
        )}
      </li>
    </Tip>
  )
}

const DOT: Record<StepState, string> = {
  done: 'border-muted-foreground bg-muted-foreground text-card',
  now: 'border-2 border-brand bg-card ring-4 ring-brand/15',
  next: 'border-foreground bg-card',
  later: 'border-dashed border-muted-foreground/50 bg-card',
  blocked: 'border-amber-500 bg-amber-500 text-amber-950 dark:border-amber-400 dark:bg-amber-400',
}

function Dot({ state, small = false }: { state: StepState; small?: boolean }) {
  return (
    <span
      className={`relative z-10 grid shrink-0 place-items-center rounded-full border-[1.5px] ${small ? 'size-4' : 'size-5'} ${DOT[state]}`}
    >
      {state === 'done' && <Check className={small ? 'size-2.5' : 'size-3'} strokeWidth={3} />}
      {state === 'now' && <span className={`rounded-full bg-brand ${small ? 'size-1.5' : 'size-2'}`} />}
      {state === 'blocked' && <span className="text-[10px] leading-none font-bold">!</span>}
    </span>
  )
}
