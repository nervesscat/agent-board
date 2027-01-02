import {
  Activity,
  CircleDashed,
  ClockAlert,
  Eye,
  Hammer,
  Hand,
  Hourglass,
  type LucideIcon,
  Moon,
  Unplug,
} from 'lucide-react'
import type { TFunction } from 'i18next'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Markdown } from '#/components/Markdown'
import { spokenDuration } from '#/components/WorkTimeline'
import { Tip } from '#/components/ui/tooltip'
import { useNow, useServerOffset } from '#/lib/useNow'
import {
  onServerClock,
  workLine,
  workShares,
  workStateName,
  type WorkLineState,
  type WorkTimelineLike,
} from '#/lib/workStatus'
import type { WorkTotals as Totals } from '#/lib/workTimeline'

/** A duration in words for the summary: `43 min`, `1 h 5 min`; `0` for none. */
const dur = (ms: number, t: TFunction) => (ms > 0 ? spokenDuration(ms, t) : '0')

/**
 * Each state's icon and its colour. The shape carries the state; the colour only agrees with it, so no state is told by colour
 * alone. `lost` (an unplugged cable) and `no-word` (a clock with an alert) are told apart by shape too.
 */
export const WORK_STATE_ICON: Record<WorkLineState, { Icon: LucideIcon; tone: string }> = {
  waiting: { Icon: Hand, tone: 'text-amber-700 dark:text-amber-400' },
  'your-turn': { Icon: Eye, tone: 'text-violet-700 dark:text-violet-400' },
  lost: { Icon: Unplug, tone: 'text-rose-700 dark:text-rose-400' },
  'no-word': { Icon: ClockAlert, tone: 'text-orange-700 dark:text-orange-400' },
  quiet: { Icon: Moon, tone: 'text-muted-foreground' },
  working: { Icon: Activity, tone: 'text-emerald-700 dark:text-emerald-400' },
  nothing: { Icon: CircleDashed, tone: 'text-muted-foreground' },
}

/** The states a person has to act on: these are said in words beside the icon. The others are an icon and a time. */
const SAID: ReadonlySet<WorkLineState> = new Set(['waiting', 'your-turn', 'lost', 'no-word'])

/**
 * One ticket's work-state line, as its state's icon: one element per ticket row (`data-testid="work-line"`,
 * `data-state` one of the seven), with how long it has been so beside it. A state that needs a person says its
 * short name too ("Lost contact 2h"): nobody has to know the icon to see that something is wrong. Its accessible
 * name is the line's text, and its tooltip the full line, the per-agent detail and the why, opened by focus, hover
 * or a tap. A state with nothing to add to its line has no tooltip and is not a keyboard stop. The clock correction
 * to the server's happens once, inside: a caller passes the server's own time or nothing, never a time already put
 * on it.
 */
export function WorkLine({
  timeline,
  now,
  stage = null,
  variant = 'inline',
  more = '',
  tooltip = true,
  told = false,
  className = '',
}: {
  timeline: WorkTimelineLike
  /** The server's clock, when the caller already put `now` on it; omitted, the browser's, corrected once. */
  now?: Date | number
  /** The active stage's name when it is not the project's default one: the why then names it. */
  stage?: string | null
  /**
   * `inline` for a line, with how long it has been so; `badge` for a card or a list row, which has its own time;
   * `words` for a row that draws the icon in its own column (`WorkMark`).
   */
  variant?: 'inline' | 'badge' | 'words'
  /** One more line for the tooltip, after the state's own. */
  more?: string
  /** Off, the icon has no tooltip and is not a keyboard stop. */
  tooltip?: boolean
  /** What stands beside it says in words that a person is waited on (the stage's name, a decision badge): it stays an icon. */
  told?: boolean
  className?: string
}) {
  const { t } = useTranslation()
  const tick = useNow(60_000)
  const offset = useServerOffset(timeline.now)
  const [open, setOpen] = useState(false)
  // A tip a tap opened stays while the pointer or the focus moves on (base-ui closes a tip on those): a tap
  // elsewhere, Escape or a scroll closes it instead.
  const [byTap, setByTap] = useState(false)
  // The click a tap sends after opening the tip: it is the icon's own, not the enclosing link's.
  const tapClick = useRef(false)
  useEffect(() => {
    if (!byTap) return
    const close = () => {
      setOpen(false)
      setByTap(false)
    }
    const outside = (e: PointerEvent) => {
      const target = e.target instanceof Element ? e.target : null
      if (target?.closest('[data-tip], [data-slot="tooltip-content"]')) return
      close()
    }
    document.addEventListener('pointerdown', outside)
    // From the next frame on, as the tooltip's own scroll close: a scroll that comes with the tap is not one to close for.
    const frame = requestAnimationFrame(() =>
      window.addEventListener('scroll', close, { capture: true, passive: true }),
    )
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('pointerdown', outside)
      window.removeEventListener('scroll', close, { capture: true })
    }
  }, [byTap])
  const onOpenChange = (next: boolean, details: { reason: string }) => {
    if (!next && byTap && ['trigger-hover', 'trigger-focus', 'trigger-press'].includes(details.reason)) return
    if (!next) setByTap(false)
    setOpen(next)
  }
  const at = now === undefined ? onServerClock(tick, offset) : +now
  const line = workLine(timeline, at, stage, t)
  if (!line) return null
  // The line's why already carries the per-agent detail where it has nothing else to say (a working or
  // a lost run); a state whose why says something else (a stall, a quiet day) keeps the detail beside
  // it. Either way the detail is in the tooltip once.
  const why = [line.why, ...line.detail.filter((d) => !line.why.includes(d)), more].filter(Boolean).join('\n')
  const tipped = tooltip
  const { Icon, tone } = WORK_STATE_ICON[line.state]
  const measure = variant === 'badge' ? '' : line.measure
  const isTold = told && (line.state === 'waiting' || line.state === 'your-turn')
  const name = SAID.has(line.state) && !isTold ? workStateName(line.state, t) : ''
  // The row draws the icon, and what stands beside it says the state: with no time to add there is nothing to show.
  if (variant === 'words' && !name && !measure) return null
  const icon = (
    <span
      role="img"
      // The other states' lines hold their time.
      aria-label={line.state === 'waiting' && line.detail[0] ? `${line.text} · ${line.detail[0]}` : line.text}
      data-testid="work-line"
      data-state={line.state}
      // Every state's icon is a keyboard stop: focus opens its tooltip, the full line and what it adds.
      tabIndex={tipped ? 0 : undefined}
      // Hover does not exist on a touch screen: a tap opens the tooltip there.
      onPointerDown={() => {
        tapClick.current = false
      }}
      onPointerUp={(e) => {
        if (tipped && e.pointerType === 'touch') {
          tapClick.current = true
          setOpen(true)
          setByTap(true)
        }
      }}
      // A tap on the icon opens its tooltip and goes no further: an enclosing link (a card, a row) keeps it.
      onClick={(e) => {
        if (!tapClick.current) return
        tapClick.current = false
        e.preventDefault()
        e.stopPropagation()
      }}
      className={`rounded-sm font-medium whitespace-nowrap tabular-nums outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring ${variant === 'badge' ? 'text-xs' : ''} ${tone}`}
    >
      {variant !== 'words' && (
        <Icon
          aria-hidden
          className={`inline-block size-4 align-[-0.25em] ${line.state === 'working' ? 'motion-safe:animate-pulse' : ''}`}
        />
      )}
      {name && ` ${name}`}
      {measure && <span className={name ? 'font-normal' : undefined}>{` ${measure}`}</span>}
    </span>
  )
  const shown = tipped ? (
    <Tip
      // An agent's words can hold a link to press. Without one the bubble stands in no one's way: these marks stand
      // one above the other in a list.
      interactive={/\]\(|https?:/.test(why)}
      content={<Markdown inline>{[line.text, why].filter(Boolean).join('\n')}</Markdown>}
      open={open}
      onOpenChange={onOpenChange}
      keepOnClick
    >
      {icon}
    </Tip>
  ) : (
    icon
  )
  return <span className={className}>{shown}</span>
}

/** The state's icon alone, for the icon column of a row whose words `WorkLine` says (`variant="words"`). */
export function WorkMark({ timeline, now }: { timeline: WorkTimelineLike; now: Date | number }) {
  const { t } = useTranslation()
  const line = workLine(timeline, now, null, t)
  if (!line) return null
  const { Icon, tone } = WORK_STATE_ICON[line.state]
  return <Icon aria-hidden className={tone} />
}

/**
 * What the agent last said it is doing, in its own words, while the ticket is in an active stage. Who said it and
 * when are in the state icon's tooltip. Nothing when it said nothing: the phase alone is in the chart.
 */
export function LastNote({ timeline }: { timeline: WorkTimelineLike }) {
  const note = timeline.stage?.kind === 'active' ? timeline.lastHeard?.note : ''
  if (!note) return null
  return (
    <p data-testid="last-note" className="text-sm [overflow-wrap:anywhere] text-muted-foreground">
      <Markdown inline>{note}</Markdown>
    </p>
  )
}

/**
 * Worked and waited time as one line, with a proportion bar and a tooltip that defines them. A ticket that never waited
 * says only what it worked: "Waited 0" would deny the wait on a person drawn above it, which is not counted here.
 */
export function WorkSummary({ totals, className = '' }: { totals: Totals; className?: string }) {
  const { t } = useTranslation()
  const s = workShares(totals)
  const waited = totals.waitingMs > 0
  const defs = [t('workStatus.defs.worked'), waited && t('workStatus.defs.waited')].filter(Boolean).join('\n')
  return (
    <div className={`${className} grid gap-1`}>
      <Tip content={defs}>
        <span
          tabIndex={0}
          data-testid="work-summary"
          className="inline-flex w-fit flex-wrap items-center gap-x-2 gap-y-0.5 text-xs tabular-nums text-muted-foreground outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring"
        >
          <span className="inline-flex items-center gap-1">
            <Hammer className="size-3" aria-hidden />
            {t('workStatus.worked')} <b className="font-medium text-foreground">{dur(totals.workingMs, t)}</b>
          </span>
          {waited && (
            <>
              <span aria-hidden>·</span>
              <span className="inline-flex items-center gap-1">
                <Hourglass className="size-3" aria-hidden />
                {t('workStatus.waited')}{' '}
                <b className="font-medium text-foreground">{dur(totals.waitingMs, t)}</b>
              </span>
            </>
          )}
        </span>
      </Tip>
      {waited && (
        <div
          aria-hidden
          className="flex h-1.5 w-full overflow-hidden rounded-full bg-muted forced-colors:outline"
        >
          <div
            className="h-full bg-foreground/70 dark:bg-foreground/60 forced-colors:bg-[CanvasText]!"
            style={{ width: `${s.worked}%` }}
          />
          <div
            className="h-full bg-muted-foreground/40"
            style={{ width: `${s.waited}%`, backgroundImage: STRIPES }}
          />
        </div>
      )}
    </div>
  )
}

/** Diagonal stripes for the waited share of the bar, so it reads apart from the worked share without colour. */
const STRIPES =
  'repeating-linear-gradient(135deg, color-mix(in oklab, currentColor 35%, transparent) 0 2px, transparent 2px 5px)'
