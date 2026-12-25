import type { TFunction } from 'i18next'
import { useState } from 'react'
import { escapeMarkdown } from '#/lib/markdownPlain'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'
import { ChevronDown } from 'lucide-react'

import { ClaimedActor } from '#/components/Actor'
import { Markdown } from '#/components/Markdown'
import { DelayedLoading, SkeletonText } from '#/components/Loading'
import { RanOn, latestFacts } from '#/components/RunFacts'
import { RunReportsWindow } from '#/components/RunReportsWindow'
import { WorkTimelineBar } from '#/components/WorkTimeline'
import { LastNote, WorkLine, WorkSummary } from '#/components/WorkStatus'
import { Button } from '#/components/ui/button'
import { Tip } from '#/components/ui/tooltip'
import {
  errorMessage,
  get,
  type TicketEvent,
  type TicketEvents,
  type TicketFull,
  type WorkTimeline,
} from '#/lib/api'
import { shared } from '#/i18n'
import { clock, shortDay, stamp } from '#/lib/format'
import { stallStage } from '#/lib/activityTimeline'
import { useStages } from '#/lib/project'
import { useNow, useServerOffset } from '#/lib/useNow'
import { onServerClock } from '#/lib/workStatus'

/**
 * The ticket's Timeline card. Its header says how the work goes (the state's icon, whose tooltip has who, since
 * when and why) and the model it ran on. Then what the agent last said it is doing, and the chart. The rest is
 * folded under "Show more": the worked and waited time, and the story: one sentence per event, oldest first, the
 * consecutive rows of one actor under one actor line, and a wait's start and end as one row with its duration.
 * Heartbeats are not part of the story: they only keep a ticket's lease, and the state and the chart already say
 * whether it is being worked.
 */
export function WorkTimelineCard({ t }: { t: TicketFull }) {
  const { t: tr } = useTranslation()
  const stages = useStages(t.projectId)
  const [more, setMore] = useState(false)
  const { data, error } = useQuery({
    queryKey: ['ticket-events', t.id],
    queryFn: () => get<TicketEvents>(`/api/tickets/${t.id}/events`),
    refetchInterval: 10_000,
  })
  const now = onServerClock(useNow(1000), useServerOffset(data?.timeline.now))
  const stageName = (key: string) => stages.find((s) => s.key === key)?.name ?? key
  const events = data ? oldestFirst(data.events) : []
  const rows = data ? storyRows(events, data.timeline, now, stageName, tr) : []
  // Only made so far: the story would be that one line, which is at the ticket's title.
  const begun = events.some((e) => e.kind !== 'stage' || e.fromStage)
  const totals = data?.timeline.totals
  const ran = data ? latestFacts(data.timeline.spans) : null
  return (
    <section className="rounded-lg border p-4" aria-label={tr('workTimeline.card.title')}>
      <div className="mb-3 flex items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 text-sm">
          <h2 className="font-medium">{tr('workTimeline.card.title')}</h2>
          {data && <WorkLine timeline={data.timeline} stage={stallStage(stages, t.status)} />}
        </div>
        {/* A long model name is cut, whole behind its icon: it takes half the line at most. */}
        <div className="flex max-w-1/2 shrink-0 items-center gap-1">
          {ran && <RanOn facts={ran} />}
          <RunReportsWindow projectId={t.projectId} reports={t.runReports} serverNow={data?.timeline.now} />
        </div>
      </div>
      {error ? (
        <p className="text-sm text-destructive">{errorMessage(error)}</p>
      ) : !data ? (
        <DelayedLoading label={tr('loading.timeline')}>
          <SkeletonText lines={3} />
        </DelayedLoading>
      ) : (
        <div className="space-y-3">
          <LastNote timeline={data.timeline} />
          <WorkTimelineBar
            timeline={data.timeline}
            reports={{ projectId: t.projectId, ticketId: t.id, known: t.runReports }}
          />
          {begun && (
            <div className="space-y-3">
              {/* Its words start where the card's text does: the button's own padding stands outside. */}
              <Button
                variant="ghost"
                size="sm"
                className="-ml-2.5"
                aria-expanded={more}
                aria-controls="timeline-story"
                onClick={() => setMore((v) => !v)}
              >
                {more ? tr('workTimeline.card.showLess') : tr('workTimeline.card.showMore')}
                <ChevronDown
                  className={`size-3.5 transition-transform ${more ? 'rotate-180' : ''}`}
                  aria-hidden
                />
              </Button>
              {more && (
                <div id="timeline-story" className="space-y-4">
                  {!!totals && totals.workingMs + totals.waitingMs > 0 && <WorkSummary totals={totals} />}
                  <ul aria-label={tr('workTimeline.card.story')} className="space-y-3 text-xs">
                    {groupRuns(rows).map((run) => (
                      <li key={run.rows[0]!.id}>
                        {run.day && (
                          <h3 className="mb-2 flex items-center gap-2 pt-1 font-medium">
                            {run.day}
                            <span className="h-px flex-1 bg-border" aria-hidden />
                          </h3>
                        )}
                        <div className="mb-1 flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
                          {/* The name an event claims may be free text: who recorded it follows when that is someone else. */}
                          <ClaimedActor
                            name={run.agent}
                            by={run.by}
                            className="min-w-0 flex-wrap break-all"
                          />
                        </div>
                        <ul className="space-y-1 border-l pl-3">
                          {run.rows.map((r) => (
                            <li key={r.id} className="flex min-w-0 items-baseline gap-x-2">
                              <Tip content={stamp(r.at)}>
                                <time
                                  dateTime={r.at}
                                  className="shrink-0 font-mono text-muted-foreground tabular-nums"
                                >
                                  {clock(r.at)}
                                </time>
                              </Tip>
                              <span className="min-w-0 break-words">
                                <Markdown inline>{r.text}</Markdown>
                              </span>
                            </li>
                          ))}
                        </ul>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  )
}

// --- The story: events as rows, folded into runs of one actor ---

/** One sentence of the story: when, who (the actor and who recorded it), and what it says. */
type Row = { id: number; at: string; agent: string; by: string; text: string }
/** The consecutive rows of one actor on one day, under one actor line; `day` when they are the day's first. */
type Run = { agent: string; by: string; rows: Row[]; day: string }

/** The events from the start of the ticket to its end, without the heartbeats (a lease, not a step of the work). */
const oldestFirst = (events: TicketEvent[]) =>
  events
    .filter((e) => e.kind !== 'heartbeat')
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id - b.id)

/**
 * The rows the story shows, oldest first. A wait's end is not a row of its own: its start carries both
 * ends and the duration (a wait still open runs to now on a live ticket).
 */
function storyRows(
  events: TicketEvent[],
  timeline: WorkTimeline,
  now: number,
  stageName: (key: string) => string,
  tr: TFunction,
): Row[] {
  const startIds = new Set(events.filter((e) => e.kind === 'wait_start').map((e) => e.id))
  const endOf = new Map<number, TicketEvent>()
  for (const e of events) if (e.kind === 'wait_end' && e.refId !== null) endOf.set(e.refId, e)
  const lastAt = events.at(-1)?.at
  const ticketEnd = timeline.live ? now : Date.parse(timeline.end ?? lastAt ?? new Date(now).toISOString())
  const rows: Row[] = []
  for (const e of events) {
    if (e.kind === 'wait_end' && e.refId !== null && startIds.has(e.refId)) continue
    const text =
      e.kind === 'wait_start' ? waitRowText(e, endOf.get(e.id), ticketEnd, tr) : sentence(e, stageName, tr)
    rows.push({ id: e.id, at: e.at, agent: e.agent, by: e.by, text })
  }
  return rows
}

/**
 * A wait's row: whom it waited for and how long, then the note its end gave when there is one. A wait not
 * yet ended runs to `ticketEnd`.
 */
export function waitRowText(
  start: Pick<TicketEvent, 'at' | 'reason' | 'note'>,
  end: Pick<TicketEvent, 'at' | 'note'> | undefined,
  ticketEnd: number,
  tr: TFunction = shared.t,
): string {
  // A wait on the reader has sentences of its own: languages decline "you".
  const you = start.reason === 'human'
  const who = waitTarget(start.reason, start.note, tr)
  if (!end) {
    const duration = waitFor(ticketEnd - Date.parse(start.at), tr)
    return you
      ? tr('workTimeline.story.waitingForYou', { duration })
      : tr('workTimeline.story.waitingFor', { who, duration })
  }
  const note = end.note ? `: ${end.note}` : ''
  const duration = waitFor(Date.parse(end.at) - Date.parse(start.at), tr)
  return you
    ? tr('workTimeline.story.waitedForYou', { duration, note })
    : tr('workTimeline.story.waitedFor', { who, duration, note })
}

/**
 * The consecutive rows of one actor (name and recorder) as one run, a new one each day. The rows give their
 * time alone, so each day is named over its first run; a story that is all of today needs no name.
 */
export function groupRuns(rows: Row[], today = new Date().toDateString()): Run[] {
  const dayOf = (r: Row) => new Date(r.at).toDateString()
  const dated = rows.some((r) => dayOf(r) !== today)
  const runs: Run[] = []
  let day = ''
  for (const r of rows) {
    const last = runs.at(-1)
    const sameDay = dayOf(r) === day
    day = dayOf(r)
    if (last && sameDay && last.agent === r.agent && last.by === r.by) last.rows.push(r)
    else runs.push({ agent: r.agent, by: r.by, rows: [r], day: dated && !sameDay ? shortDay(r.at) : '' })
  }
  return runs
}

/** One event as a plain sentence, without its actor (the actor line above its run says who). */
export function sentence(e: TicketEvent, stageName: (key: string) => string, tr: TFunction): string {
  // The names are escaped here: the story is plain text, read once, where the row is shown.
  const name = e.phase ? escapeMarkdown(e.phase) : tr('workTimeline.work')
  const phase = e.round !== null ? tr('workTimeline.phaseRound', { phase: name, round: e.round }) : name
  const note = e.note ? `: ${e.note}` : ''
  switch (e.kind) {
    case 'span_start':
      return tr('workTimeline.story.started', { phase, note })
    case 'span_end':
      return tr('workTimeline.story.ended', { phase, note })
    case 'handoff': {
      // The giver is named when it is not the recorder (the actor line names the recorder).
      const from =
        e.fromAgent && e.fromAgent !== e.agent
          ? tr('workTimeline.story.handoffFrom', { name: escapeMarkdown(e.fromAgent) })
          : ''
      return tr('workTimeline.story.handoff', {
        from,
        to: e.toAgent ? escapeMarkdown(e.toAgent) : tr('workTimeline.story.someone'),
        note,
      })
    }
    case 'wait_start':
      return tr('workTimeline.story.waiting', { who: waitTarget(e.reason, e.note, tr) })
    case 'wait_end':
      return tr('workTimeline.story.stoppedWaiting', { who: waitTarget(e.reason, e.note, tr), note })
    case 'stage':
      return e.fromStage
        ? tr('workTimeline.story.movedTo', { stage: escapeMarkdown(stageName(e.toStage)) })
        : tr('workTimeline.story.createdIn', { stage: escapeMarkdown(stageName(e.toStage)) })
    case 'push':
      // The event's note already says what was pushed; the verb is only the fallback.
      return e.note || tr('workTimeline.story.pushed')
    case 'pr':
      return tr('workTimeline.story.openedPr', { note })
    case 'merge':
      return e.note || tr('workTimeline.story.merged')
    case 'preview':
      return tr('workTimeline.story.preview', { note: e.note })
    default:
      return e.note || e.kind
  }
}

/** What a wait is for: its reason, or for `other` the note that says what (`spec`). */
function waitTarget(reason: string, note: string, tr: TFunction): string {
  switch (reason) {
    case 'other':
      return note || tr('workTimeline.story.somethingElse')
    case 'lock':
      return note ? tr('workTimeline.story.lockNote', { note }) : tr('workTimeline.story.lock')
    case 'human':
      return tr('workTimeline.story.you')
    case 'mcp':
      return tr('workTimeline.story.mcp')
    default:
      return reason || tr('workTimeline.story.somethingElse')
  }
}

/** A duration for the story: `0 s`, `85 s`, `1 min 25 s`, `43 min`, `2 h 5 min`. */
function waitFor(ms: number, tr: TFunction): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return tr('workTimeline.story.seconds', { count: s })
  const m = Math.floor(s / 60)
  const r = s % 60
  if (m < 60)
    return r
      ? tr('workTimeline.story.minutesSeconds', { m, s: r })
      : tr('workTimeline.story.minutes', { count: m })
  const h = Math.floor(m / 60)
  const rest = m % 60
  return rest
    ? tr('workTimeline.story.hoursMinutes', { h, m: rest })
    : tr('workTimeline.story.hours', { count: h })
}
