import { Link } from '@tanstack/react-router'
import type { TFunction } from 'i18next'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Actor } from '#/components/Actor'
import { Empty } from '#/components/Empty'
import { LoadFailed } from '#/components/LoadProblem'
import { DelayedLoading, SkeletonCard } from '#/components/Loading'
import { Markdown } from '#/components/Markdown'
import { RowProjectName } from '#/components/Scope'
import { ReviewResultButton } from '#/components/ReviewResult'
import { SettingsChangeDiff } from '#/components/daily/SettingsChangeDiff'
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '#/components/ui/accordion'
import { Button } from '#/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '#/components/ui/popover'
import { Tip } from '#/components/ui/tooltip'
import { errorMessage, type DailyPayload } from '#/lib/api'
import { useBoardZone, wallClock } from '#/lib/boardClock'
import { clock, dayName } from '#/lib/format'
import { escapeMarkdown } from '#/lib/markdownPlain'
import { RowProject } from '#/lib/project'
import { remember } from '#/lib/remembered'
import { useHydrated } from '#/lib/useHydrated'
import { cn } from '#/lib/utils'

const KINDS = [
  'ticket',
  'task',
  'update',
  'comment',
  'pr',
  'review',
  'workspace',
  'agent',
  'project',
  'summary',
  'report',
  'handoff',
] as const
const isKind = (kind: string): kind is (typeof KINDS)[number] => (KINDS as readonly string[]).includes(kind)
const kindCount = (kind: string, n: number, t: TFunction) =>
  isKind(kind) ? t(`activityLog.kind.${kind}`, { count: n }) : `${n} ${kind}`

type Line = DailyPayload['activity'][number]

/**
 * What everyone did on the day, with how many actions (of each kind on hover) and by whom on top, then hour by
 * hour: each hour closed until opened, on its own or all at once. This browser remembers which hours
 * of a day were open. On the all-projects page each line names its project.
 */
export function ActivityLog({
  activity,
  stale,
  failed,
  projectId,
  scope,
  date,
}: {
  /** The day's activity; undefined while it loads. */
  activity: DailyPayload['activity'] | undefined
  /** The activity shown is the previous day's, until this day's arrives. */
  stale?: boolean
  /** Why the read failed, said in the activity's place. */
  failed?: unknown
  projectId?: number
  /** Several projects, as their address writes them: the hours left open are this page's own. */
  scope?: string
  date: string
}) {
  const { t } = useTranslation()
  const zone = useBoardZone()
  const { open, change: setOpen, restored } = useOpenHours(projectId ?? scope ?? 'all', date)
  // An empty previous day kept while this one loads is not this day's answer: no empty message yet.
  if (!activity || (stale && !activity.length))
    return failed ? (
      <LoadFailed error={failed} text={t('daily.loadError', { error: errorMessage(failed) })} />
    ) : (
      <DelayedLoading label={t('loading.activity')}>
        <SkeletonCard lines={5} />
      </DelayedLoading>
    )
  if (!activity.length) return <Empty>{t('activityLog.empty', { date: dayName(date) })}</Empty>

  const hours = new Map<string, Line[]>()
  for (const a of activity) {
    const h = `${String(Math.floor(wallClock(a.createdAt, zone).minutes / 60)).padStart(2, '0')}:00`
    hours.set(h, [...(hours.get(h) ?? []), a])
  }
  const hourWidth = Math.max(
    ...[...hours.values()].map((items) => hourLabel(items[0]!.createdAt, zone).length),
  )
  const kinds = new Map<string, number>()
  for (const a of activity) kinds.set(a.kind, (kinds.get(a.kind) ?? 0) + 1)
  const actors = new Set(activity.map((a) => a.actor))
  const shown = open.filter((h) => hours.has(h))
  const ofEachKind = [...kinds].map(([k, n]) => kindCount(k, n, t)).join('\n')

  return (
    <section
      className={cn('space-y-3', stale && 'opacity-60 transition-opacity')}
      aria-label={t('activityLog.region')}
      aria-busy={stale || undefined}
    >
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <Tip content={ofEachKind}>
          <span
            tabIndex={0}
            className="rounded outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring"
          >
            {t('activityLog.actions', { count: activity.length })}
          </span>
        </Tip>
        <Popover>
          <PopoverTrigger
            render={
              <button type="button" className="underline-offset-4 hover:text-foreground hover:underline" />
            }
          >
            {t('activityLog.contributors', { count: actors.size })}
          </PopoverTrigger>
          <PopoverContent align="start" className="w-64 text-xs">
            <p className="mb-2 font-medium">{t('activityLog.contributorsTitle')}</p>
            <ul className="space-y-1">
              {[...actors]
                .sort((a, b) => a.localeCompare(b))
                .map((a) => (
                  <li key={a} className="break-words">
                    {a}
                  </li>
                ))}
            </ul>
          </PopoverContent>
        </Popover>
        {/* One button: it opens what is still closed, then closes the lot. */}
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="ml-auto"
          onClick={() => setOpen(shown.length < hours.size ? [...hours.keys()] : [])}
        >
          {shown.length < hours.size ? t('activityLog.openAll') : t('activityLog.closeAll')}
        </Button>
      </div>

      <Accordion
        multiple
        value={shown}
        onValueChange={(value) => setOpen(value as string[])}
        className="rounded-lg border px-3"
      >
        {[...hours].map(([hour, items]) => (
          <AccordionItem key={hour} value={hour}>
            <AccordionTrigger>
              {/* 1:00 AM under 12:00 AM: the counts beside them stay in one column. */}
              <span className="shrink-0 text-right font-mono text-xs" style={{ minWidth: `${hourWidth}ch` }}>
                {hourLabel(items[0]!.createdAt, zone)}
              </span>
              <span className="min-w-6 shrink-0 text-right text-xs font-normal text-muted-foreground tabular-nums">
                <span aria-hidden>{items.length}</span>
                <span className="sr-only">{t('activityLog.actions', { count: items.length })}</span>
              </span>
              <span className="min-w-0 truncate text-xs font-normal text-muted-foreground">
                {[...new Set(items.map((a) => a.actor))].join(', ')}
              </span>
            </AccordionTrigger>
            {/* What was left open is there at once; only what is pressed unfolds. */}
            <AccordionContent instant={restored}>
              <ul className="space-y-1 border-l pl-3">
                {items.map((a) => (
                  <ActivityLine key={a.id} line={a} withProject={!projectId} />
                ))}
              </ul>
            </AccordionContent>
          </AccordionItem>
        ))}
      </Accordion>
    </section>
  )
}

/** The full hour a line is in, written as the lines under it write their times. */
function hourLabel(iso: string, zone?: string) {
  const past = wallClock(iso, zone).minutes % 60
  return clock(new Date(new Date(iso).getTime() - past * 60_000).toISOString(), zone)
}

/**
 * What was done, beside who did it: it wraps in a column of its own, or under them where there is no room for one.
 * A long word (a URL, a path) breaks anywhere rather than widen the page on a phone.
 */
const DONE = 'min-w-0 wrap-anywhere sm:flex-1 sm:basis-72'

/**
 * A line about a ticket: its words up to the ticket's name open the ticket, and what an agent wrote after it keeps the
 * links of its own.
 */
function TicketDone({ text, id, ticket }: { text: string; id: number; ticket: NonNullable<Line['ticket']> }) {
  // Under another name since, the number alone ends the link.
  const named = `#${id} ${escapeMarkdown(ticket.title)}`
  const at = text.indexOf(named)
  const number = new RegExp(`#${id}(?!\\d)`).exec(text)
  const end = at >= 0 ? at + named.length : number ? number.index + number[0].length : text.length
  return (
    <span className={DONE}>
      <Link
        to="/projects/$id/features/$ticketId"
        params={{ id: String(ticket.projectId), ticketId: String(id) }}
        className="hover:underline"
      >
        <Markdown inline links="text">
          {text.slice(0, end)}
        </Markdown>
      </Link>
      {/* Markdown drops the space a text starts with. */}
      {text[end] === ' ' && ' '}
      {end < text.length && <Markdown inline>{text.slice(end)}</Markdown>}
    </span>
  )
}

function ActivityLine({ line: a, withProject }: { line: Line; withProject: boolean }) {
  const { t } = useTranslation()
  const zone = useBoardZone()
  return (
    <li className="flex flex-wrap items-baseline gap-x-2 text-sm">
      <span className="font-mono text-[11px] text-muted-foreground">{clock(a.createdAt, zone)}</span>
      <RowProject value={a.projectId ?? undefined}>
        <Actor name={a.actor} />
      </RowProject>
      {withProject && <RowProjectName name={a.project ?? undefined} />}
      {a.refType === 'review' && a.refId ? (
        <ReviewResultButton
          resultId={a.refId}
          className={cn(DONE, 'text-left hover:underline')}
          tip={t('activityLog.openReview')}
        >
          <Markdown inline links="text">
            {a.text}
          </Markdown>
        </ReviewResultButton>
      ) : a.refType === 'report-settings-change' && a.refId ? (
        <SettingsChangeDiff changeId={a.refId}>
          <Markdown inline links="text">
            {a.text}
          </Markdown>
        </SettingsChangeDiff>
      ) : a.refType === 'instruction-change' && a.projectId ? (
        // The change in the project's instructions history, with its diff.
        <Link
          to="/projects/$id/instructions"
          params={{ id: String(a.projectId) }}
          hash="instructions-history"
          className={cn(DONE, 'hover:underline')}
        >
          <Markdown inline links="text">
            {a.text}
          </Markdown>
        </Link>
      ) : a.ticket && a.refId ? (
        <TicketDone text={a.text} id={a.refId} ticket={a.ticket} />
      ) : (
        <Markdown inline className={DONE}>
          {a.text}
        </Markdown>
      )}
    </li>
  )
}

// The hours left open on each day, per page (a project's, or every project's), for the last days opened.
const DAYS_KEPT = 14
const storageKey = (scope: number | string) => `daily-open-hours:${scope}`

function readOpen(scope: number | string): Record<string, string[]> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(storageKey(scope)) ?? '{}')
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return {}
    return Object.fromEntries(
      Object.entries(saved).flatMap(([day, hours]) =>
        Array.isArray(hours) ? [[day, hours.filter((h): h is string => typeof h === 'string')]] : [],
      ),
    )
  } catch {
    // Unavailable or unreadable: every hour starts closed.
    return {}
  }
}

const leftOpen = (scope: number | string, date: string): string[] => readOpen(scope)[date] ?? []

function saveOpen(scope: number | string, date: string, hours: string[]) {
  // The day just changed goes last, so the oldest are the ones dropped.
  const { [date]: _old, ...rest } = readOpen(scope)
  const days = hours.length ? { ...rest, [date]: hours } : rest
  remember(storageKey(scope), JSON.stringify(Object.fromEntries(Object.entries(days).slice(-DAYS_KEPT))))
}

/**
 * The hours open on the page's day, all closed until opened. The first page of a visit reads storage only after
 * mount: the server has none, and the browser's first render must agree with the server's.
 */
function useOpenHours(scope: number | string, date: string) {
  const hydrated = useHydrated()
  // Back to the page finds them open from its first drawing on: opened after it, the page is still short when the
  // browser puts back where it was scrolled to. The first page of a visit is drawn as the server drew it.
  const [state, setState] = useState({
    date,
    hours: hydrated ? leftOpen(scope, date) : [],
    restored: true,
  })
  useEffect(() => {
    setState({ date, hours: leftOpen(scope, date), restored: true })
  }, [scope, date])
  const change = (hours: string[]) => {
    setState({ date, hours, restored: false })
    saveOpen(scope, date, hours)
  }
  return { open: state.date === date ? state.hours : [], change, restored: state.restored }
}
