import { Link } from '@tanstack/react-router'
import { Archive, ArchiveRestore, Ban, ChevronLeft, ChevronRight, Hand, Layers, Scale } from 'lucide-react'
import {
  type DragEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { useTranslation } from 'react-i18next'

import { Markdown } from '#/components/Markdown'
import { ComplexityChip } from '#/components/Complexity'
import { Empty } from '#/components/Empty'
import { NeedsBadge } from '#/components/Needs'
import { ROOM, Tag, compareTags } from '#/components/Tag'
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
import {
  Select,
  SelectContent,
  SelectCount,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#/components/ui/select'
import { Tip } from '#/components/ui/tooltip'
import { WorkLine } from '#/components/WorkStatus'
import { RowProjectName } from '#/components/Scope'
import type { TicketRow } from '#/lib/api'
import { hasWork, stallStage, timelineFromActivity } from '#/lib/activityTimeline'
import { DEFAULT_COMPLEXITY } from '#/lib/constants'
import { ago, stamp } from '#/lib/format'
import { type Dropped, useFlip, useStagger } from '#/lib/motion'
import { named } from '#/lib/named'
import { RowProject, useProject } from '#/lib/project'
import { type MergedColumn, columnOf, mergedColumn, placeInMerged, stageIn } from '#/lib/scopeStages'
import type { ScopeView } from '#/lib/scopeView'
import { type StageLike, columnOrder, isClosed, stageBadge, stageOf } from '#/lib/stages'
import { nameFirst } from '#/lib/tickets'

/** Where a card goes in its own column: right above or below another card of it. */
export type Placement = { anchor: number; side: 'above' | 'below' }

/**
 * Tickets in the project's stage columns. Drag a card onto another column to change its stage, or up
 * and down its own column to change its place there (a line shows where it lands). In a review column
 * the order is the merge order, read top to bottom. Clicking a card opens the ticket. A done or cancelled column can archive all its tickets at once.
 *
 * Over several projects the columns are merged (`#/lib/scopeStages`): a card takes its own project's stage of
 * the column it is dropped on, and a column its project has no stage for does not take it.
 */
export function TicketBoard({
  scopeId,
  view,
  items,
  every = items,
  onMove,
  onPlace,
  onArchiveAll,
  scroller,
  empty,
}: {
  /** The projects of the page, as its address names them: what the board remembers is kept under it. */
  scopeId: string
  view: ScopeView
  items: TicketRow[]
  /** The board's tickets with no filter: a place in a column counts the ones a filter hides too. */
  every?: TicketRow[]
  /** Move a card to a stage of its own project. */
  onMove: (ticketId: number, status: string) => void
  /** Put a card right above or below another card of its column (of the ones shown). */
  onPlace: (ticketId: number, to: Placement) => void
  onArchiveAll?: (column: MergedColumn, tickets: TicketRow[]) => void
  /** The scroller of the columns: the page's StageScroll steps it. */
  scroller: RefObject<HTMLDivElement | null>
  /** What the first column says while no column holds a ticket. */
  empty: string
}) {
  const { t: tr } = useTranslation()
  const stages = view.columns
  const [dragging, setDragging] = useState<number | null>(null)
  const [over, setOver] = useState<string | null>(null)
  // Dragging within its own column: the gap it would land in, 0 above the first card.
  const [slot, setSlot] = useState<number | null>(null)
  // A phone shows one stage at a time: the one picked, else the one the work is in when it holds a ticket (a
  // phone is for a look at what goes on, and the backlog comes first), else the first that holds one.
  const [pickedStage, pickStage] = useRememberedStage(`features.board.stage.${scopeId}`, stages)
  // Of several projects, none says which stage work starts in.
  const { data: project } = useProject(scopeId)
  const holding = stages.filter((s) => mergedColumn(items, s).length > 0)
  const working = holding.filter((s) => s.kind === 'active')
  const activeStage = (
    stages.find((s) => s.key === pickedStage) ??
    working.find((s) => s.key === project?.workStage) ??
    working[0] ??
    holding[0] ??
    stages[0]
  )?.key
  const stageItems = stages.map((s) => ({ value: s.key, label: s.name }))
  const dragged = items.find((x) => x.id === dragging)
  const draggedFrom = dragged && columnOf(stages, dragged)?.key
  const endDrag = () => {
    setDragging(null)
    setOver(null)
    setSlot(null)
  }
  // Where in the card the pointer took hold of it, and the card just let go of with where that was: it
  // settles from there (useFlip below).
  const grip = useRef({ x: 0, y: 0 })
  const dropped = useRef<Dropped | null>(null)
  /** Where a card dropped into gap `at` of its own column goes; null where the drop would change nothing. */
  const placement = (stage: MergedColumn, column: TicketRow[], id: number, at: number) => {
    const to = slotPlacement(column, id, at)
    return to && (!view.combined || placeInMerged(every, stage, id, to.anchor, to.side)) ? to : null
  }
  const drop = (into: MergedColumn, column: TicketRow[], at: number, pointer: { x: number; y: number }) => {
    const t = dragged
    const status = t && stageIn(into, t.projectId)
    if (!t || !status) return endDrag()
    const to = draggedFrom === into.key ? placement(into, column, t.id, at) : null
    if (draggedFrom !== into.key || to)
      dropped.current = {
        id: String(t.id),
        at: { x: pointer.x - grip.current.x, y: pointer.y - grip.current.y },
      }
    if (draggedFrom !== into.key) onMove(t.id, status)
    else if (to) onPlace(t.id, to)
    endDrag()
  }
  // A card that changes stage or place travels there, whoever moved it: the person, or a change that arrived.
  useFlip(
    scroller,
    stages
      .map(
        (s) =>
          `${s.key}:${mergedColumn(items, s)
            .map((t) => t.id)
            .join(',')}`,
      )
      .join('|'),
    dropped,
  )
  const frame = useRef<HTMLDivElement>(null)
  useFillHeight(frame)
  const scrollKey = `features.board.${scopeId}`
  useRememberedScroll(scrollKey, scroller, stages.length > 0)
  return (
    <div ref={frame} className="flex flex-col md:min-h-80">
      {stages.length > 0 && activeStage && (
        <div className="mb-2 md:hidden">
          <Select value={activeStage} onValueChange={(v) => v && pickStage(v)} items={stageItems}>
            <SelectTrigger className="w-full" aria-label={tr('ticketBoard.stage')}>
              <SelectValue>
                {(key: string) => {
                  const s = stages.find((stage) => stage.key === key)
                  return (
                    s && (
                      <>
                        <span className="truncate">{s.name}</span>
                        <SelectCount>{mergedColumn(items, s).length}</SelectCount>
                      </>
                    )
                  )
                }}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {stages.map((s) => (
                <SelectItem key={s.key} value={s.key}>
                  <span className="truncate">{s.name}</span>
                  <SelectCount>{mergedColumn(items, s).length}</SelectCount>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
      {/* Fixed-width columns side by side, scrolling sideways; each one as tall as the board, scrolling its own cards. */}
      <div
        ref={scroller}
        data-scroll-restoration-id={scrollKey}
        data-empty-board={items.length === 0 || undefined}
        className="flex min-h-0 flex-1 flex-col gap-3 overflow-x-auto pb-2 md:flex-row"
      >
        {stages.map((stage) => {
          const { key: status, name, kind } = stage
          const column = mergedColumn(items, stage)
          const own = dragging !== null && draggedFrom === status
          // Archives them all, on a column of finished tickets.
          const archives = isClosed(kind) && column.length > 0 ? onArchiveAll : undefined
          // Its project has no such stage: the column does not take the card, and says so while it is held.
          const refuses = dragged !== undefined && stageIn(stage, dragged.projectId) === undefined
          // The line where a card dragged in its own column would land; none where it would not move.
          const line = own && slot !== null && placement(stage, column, dragging, slot) ? slot : null
          // Taking both dragenter and dragover is what marks the column as a place to drop.
          const dragOver = (e: DragEvent<HTMLDivElement>) => {
            if (dragging === null || refuses) return
            e.preventDefault()
            e.dataTransfer.dropEffect = 'move'
            if (over !== status) setOver(status)
            if (own) {
              const at = slotAt(e.currentTarget, e.clientY)
              if (at !== slot) setSlot(at)
            }
          }
          return (
            <div
              key={status}
              onDragEnter={dragOver}
              onDragOver={dragOver}
              onDragLeave={(e) => {
                // Leaving for a card inside the same column is not leaving the column.
                if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
                setOver(null)
                setSlot(null)
              }}
              onDrop={(e) => {
                e.preventDefault()
                drop(stage, column, slotAt(e.currentTarget, e.clientY), { x: e.clientX, y: e.clientY })
              }}
              data-refuses={refuses || undefined}
              className={`flex w-full shrink-0 flex-col rounded-lg bg-muted/40 p-2 motion-state transition-colors md:w-72 ${
                refuses ? 'opacity-40' : ''
              } ${
                status !== activeStage ? 'max-md:hidden' : ''
              } ${over === status && draggedFrom !== status ? 'bg-primary/10 ring-2 ring-primary/40' : ''}`}
            >
              {/* On a phone the stage's name and count are in the picker right above. */}
              <div
                className={`mb-2 flex items-center justify-between px-1 text-xs font-medium uppercase tracking-wide text-muted-foreground ${archives ? 'max-md:justify-end' : 'max-md:hidden'}`}
              >
                <span className="flex min-w-0 items-center gap-1 max-md:hidden">
                  {refuses && <Ban aria-label={tr('ticketBoard.noStage')} className="size-3.5 shrink-0" />}
                  <span role="heading" aria-level={2} className="truncate">
                    {name}
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-1.5">
                  {archives && (
                    <ArchiveAll stage={name} n={column.length} onConfirm={() => archives(stage, column)} />
                  )}
                  <span className="tabular-nums max-md:hidden">{column.length}</span>
                </span>
              </div>
              <div
                data-column={status}
                data-scroll-restoration-id={`${scrollKey}.${status}`}
                className="min-h-12 flex-1 space-y-2 md:overflow-y-auto"
              >
                {items.length === 0 && status === stages[0]?.key && <Empty>{empty}</Empty>}
                {column.map((t, i) => {
                  // The card's work, from what its row carries: the one line words its stage and facts.
                  const work = timelineFromActivity(t.activity, t.stalled, hasWork(kind))
                  return (
                    <RowProject key={t.id} value={t.projectId}>
                      <div data-card={t.id} data-flip={t.id} className="relative">
                        {line === i && <DropLine at={i === 0 ? 'top-0' : '-top-[5px]'} />}
                        <Tip content={t.title}>
                          <Link
                            to="/projects/$id/features/$ticketId"
                            params={{ id: String(t.projectId), ticketId: String(t.id) }}
                            draggable
                            onDragStart={(e) => {
                              e.dataTransfer.effectAllowed = 'move'
                              e.dataTransfer.setData('text/plain', `#${t.id} ${t.title}`)
                              const box = e.currentTarget.getBoundingClientRect()
                              grip.current = { x: e.clientX - box.left, y: e.clientY - box.top }
                              dropped.current = null
                              setDragging(t.id)
                            }}
                            onDragEnd={endDrag}
                            // As tall as what it shows, up to a cap: a bare ticket stays small, a busy one stops growing.
                            className={`flex max-h-40 flex-col pointer-fine:cursor-grab overflow-hidden rounded-md border bg-card p-2.5 text-sm motion-state transition-colors hover:border-foreground/30 pointer-fine:active:cursor-grabbing max-md:max-h-none ${
                              dragging === t.id ? 'scale-(--motion-scale-from) opacity-40' : ''
                            }`}
                          >
                            {/* The chip is a word of the title: the second line wraps under it, at the card's edge. */}
                            <div className="line-clamp-2 min-w-0 font-medium leading-snug wrap-anywhere max-md:line-clamp-none">
                              {/* The level a new ticket gets by itself goes without saying. */}
                              {t.complexity !== (t.repoId === null ? 'low' : DEFAULT_COMPLEXITY) && (
                                <ComplexityChip level={t.complexity} className="mr-1.5 align-middle" />
                              )}
                              <span className="text-muted-foreground">#{t.id}</span> {t.title}
                            </div>
                            <RowProjectName name={view.nameOf(t.projectId)} className="mt-1" />
                            {hasWork(kind) || t.tags.length > 0 ? (
                              // One row: the state, the tags, then the time at the end. It never wraps, so
                              // the time shares the line; on a narrow card the tags that do not fit are left out.
                              <div className="mt-1.5 flex items-center gap-1 text-xs text-muted-foreground">
                                <WorkLine
                                  timeline={work}
                                  stage={stallStage(view.stagesOf(t.projectId), t.status)}
                                  variant="badge"
                                  told={kind === 'blocked' || kind === 'review'}
                                  className="shrink-0"
                                />
                                {t.tags.length > 0 && (
                                  // As high as one tag: one with no room goes to the next line, which is not shown.
                                  <div className="flex h-[calc(1lh+2px)] min-w-0 flex-wrap gap-1 overflow-hidden text-[11px]">
                                    {[...t.tags].sort(compareTags).map((tag) => (
                                      <Tag key={tag} tag={tag} className="block max-w-full truncate" />
                                    ))}
                                  </div>
                                )}
                                <Updated at={t.updatedAt} />
                              </div>
                            ) : (
                              // A bare ticket has no badges: the time sits on a row of its own.
                              <div className={INFO_ROW}>
                                <Updated at={t.updatedAt} />
                              </div>
                            )}
                            {t.reviewRound !== null && (
                              <span
                                data-testid="card-review-round"
                                className="mt-1.5 inline-flex w-fit items-center rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground"
                              >
                                {tr('ticketBoard.reviewRound', { round: t.reviewRound })}
                              </span>
                            )}
                            {t.lanes.total > 0 && (
                              <LaneCount
                                lanes={t.lanes}
                                stages={view.stagesOf(t.projectId)}
                                className="mt-1.5"
                              />
                            )}
                            {/* An empty bar says no more than no bar. */}
                            {t.rollup.done > 0 && <Progress rollup={t.rollup} className="mt-auto pt-2" />}
                          </Link>
                        </Tip>
                        {line === column.length && i === column.length - 1 && <DropLine at="bottom-0" />}
                      </div>
                    </RowProject>
                  )
                })}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

/** The gap among a column's cards (`[data-card]`) nearest the pointer at `y`: 0 above the first. */
function slotAt(column: HTMLElement, y: number) {
  const cards = [...column.querySelectorAll<HTMLElement>('[data-card]')]
  const i = cards.findIndex((card) => {
    const r = card.getBoundingClientRect()
    return y < r.top + r.height / 2
  })
  return i < 0 ? cards.length : i
}

/**
 * Where dropping card `id` into gap `at` of its own column puts it: above the card below the gap, or
 * below the last card. Null when that is where it already is.
 */
function slotPlacement(column: TicketRow[], id: number, at: number): Placement | null {
  const from = column.findIndex((t) => t.id === id)
  if (from < 0 || at === from || at === from + 1) return null
  const below = column[at]
  if (below) return { anchor: below.id, side: 'above' }
  const last = column.at(-1)
  return last ? { anchor: last.id, side: 'below' } : null
}

/** Where a card dragged in its own column would land. */
function DropLine({ at }: { at: string }) {
  return (
    <div
      data-drop-indicator
      aria-hidden
      className={`motion-grow pointer-events-none absolute inset-x-0 z-10 h-0.5 rounded-full bg-primary ${at}`}
    />
  )
}

/** The column's "Archive all", asking first. */
function ArchiveAll({ stage, n, onConfirm }: { stage: string; n: number; onConfirm: () => void }) {
  const { t } = useTranslation()
  return (
    <AlertDialog>
      <Tip content={t('ticketBoard.archiveTip', { count: n, stage })}>
        <AlertDialogTrigger
          render={
            <Button
              variant="ghost"
              size="xs"
              aria-label={named(t('ticketBoard.archiveAll'), stage)}
              // Taller than the header's text, it must not push its column's cards below the other columns'.
              className="-my-0.5 h-5 px-1.5 font-normal tracking-normal normal-case"
            />
          }
        >
          <Archive /> {t('ticketBoard.archiveAll')}
        </AlertDialogTrigger>
      </Tip>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('ticketBoard.archiveTitle', { count: n })}</AlertDialogTitle>
          <AlertDialogDescription>{t('ticketBoard.archiveDescription', { stage })}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>{t('ticketBoard.archive')}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/** Decisions an agent asked the human to make that are still open. */
export function DecisionBadge({ n, className = '' }: { n: number; className?: string }) {
  const { t } = useTranslation()
  return (
    <span
      className={`inline-flex w-fit items-center gap-1 rounded bg-amber-500/10 px-1.5 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-400 ${className}`}
    >
      <Scale className="size-3" /> {t('ticketBoard.decisions', { count: n })}
    </span>
  )
}

/** Tasks and subtasks (its lanes' with them) tagged blocked: each waits on the human. */
export function BlockedTasksBadge({ n, className = '' }: { n: number; className?: string }) {
  const { t } = useTranslation()
  return (
    <span
      className={`inline-flex w-fit items-center gap-1 rounded bg-amber-500/10 px-1.5 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-400 ${className}`}
    >
      <Hand className="size-3" /> {t('ticketBoard.tasksBlocked', { count: n })}
    </span>
  )
}

const INFO_ROW =
  'mt-1.5 flex min-w-0 items-center gap-x-2 overflow-hidden text-xs whitespace-nowrap text-muted-foreground'

const Updated = ({ at }: { at: string }) => (
  <span data-testid="card-time" className="ml-auto shrink-0">
    {ago(at)}
  </span>
)

/**
 * Stretches the element down to the bottom of the window, whatever sits above it on the page. It
 * measures again when the window or the page around it changes size, e.g. a notice above it that
 * loads a moment later.
 */
function useFillHeight(ref: RefObject<HTMLDivElement | null>) {
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    // Only the desktop board fills the window: a phone shows one stage and scrolls the page.
    const wide = window.matchMedia('(min-width: 768px)')
    const fit = () => {
      if (!wide.matches) {
        el.style.height = ''
        return
      }
      const top = el.getBoundingClientRect().top + window.scrollY
      // 24px: the page's bottom padding (main's py-6), so the board ends where the page does.
      const height = `${Math.max(320, window.innerHeight - top - 24)}px`
      if (el.style.height !== height) el.style.height = height
    }
    fit()
    const around = new ResizeObserver(fit)
    if (el.parentElement) around.observe(el.parentElement)
    window.addEventListener('resize', fit)
    wide.addEventListener('change', fit)
    return () => {
      around.disconnect()
      window.removeEventListener('resize', fit)
      wide.removeEventListener('change', fit)
    }
  }, [ref])
}

type SavedScroll = { left?: number; top?: number; columns?: Record<string, number> }

function readScroll(key: string): SavedScroll | null {
  try {
    return JSON.parse(sessionStorage.getItem(key) ?? 'null') as SavedScroll | null
  } catch {
    return null
  }
}

function writeScroll(key: string, value: SavedScroll) {
  try {
    sessionStorage.setItem(key, JSON.stringify(value))
  } catch {
    // storage unavailable (private mode, blocked): the board just starts at the top
  }
}

function readStage(key: string) {
  try {
    return sessionStorage.getItem(key)
  } catch {
    return null
  }
}

function writeStage(key: string, stage: string) {
  try {
    sessionStorage.setItem(key, stage)
  } catch {
    // storage unavailable (private mode, blocked): the board just starts at the first stage
  }
}

/**
 * The stage a phone was showing, for this tab: restored when the board comes back, however it is
 * reached (a ticket's Back, the menu, a link), and across a reload. `stages` once the project's
 * columns are known, since a stage that no longer exists must not hide every column.
 */
function useRememberedStage(key: string, stages: StageLike[]): [string | undefined, (stage: string) => void] {
  const [stage, setStage] = useState<string>()
  const restoredFor = useRef<string | undefined>(undefined)
  useLayoutEffect(() => {
    // Once per board: the saved stage of this project, or none (the board's own choice) when it has
    // no say, is gone, or another project's board took this one's place.
    if (!stages.length || restoredFor.current === key) return
    restoredFor.current = key
    const saved = readStage(key)
    setStage(saved && stages.some((s) => s.key === saved) ? saved : undefined)
  }, [key, stages])
  const pick = (next: string) => {
    setStage(next)
    writeStage(key, next)
  }
  return [stage, pick]
}

/**
 * Where the board was scrolled, sideways and in each column, for this tab: restored when the page
 * comes back, however it is reached (a link, the menu, Back). `ready` once the columns are drawn.
 *
 * The board's elements stay when only the project changes. The router carries the scroll of an element from
 * the page left to the page reached, after this hook has restored it: the elements are named per project
 * (`data-scroll-restoration-id`), so one project's place is never put on another's board.
 */
function useRememberedScroll(key: string, scroller: RefObject<HTMLDivElement | null>, ready: boolean) {
  const restoredFor = useRef<string | undefined>(undefined)
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el || !ready) return
    const columns = () => [...el.querySelectorAll<HTMLElement>('[data-column]')]
    // Once per board: this project's own place, or the start when it has none, in place of the last project's.
    if (restoredFor.current !== key) {
      restoredFor.current = key
      const saved = readScroll(key)
      el.scrollLeft = saved?.left ?? 0
      for (const c of columns()) c.scrollTop = saved?.columns?.[c.dataset.column!] ?? 0
    }
    let pending = 0
    const save = () => {
      cancelAnimationFrame(pending)
      pending = requestAnimationFrame(() => {
        const before = readScroll(key)
        // A value the element coerces to 0 because it cannot scroll there is not where the reader
        // was (a phone shows one column, with nothing sideways and nothing scrolling in it): keep
        // what was saved, so a visit at phone width does not lose the desktop's position.
        const sideways = el.scrollWidth > el.clientWidth
        writeScroll(key, {
          left: sideways ? el.scrollLeft : (before?.left ?? 0),
          columns: Object.fromEntries(
            columns().map((c) => {
              const name = c.dataset.column!
              const down = c.scrollHeight > c.clientHeight
              return [name, down ? c.scrollTop : (before?.columns?.[name] ?? 0)]
            }),
          ),
        })
      })
    }
    // Scroll events do not bubble; listening while they travel down catches the columns' too.
    el.addEventListener('scroll', save, { capture: true, passive: true })
    return () => {
      cancelAnimationFrame(pending)
      el.removeEventListener('scroll', save, { capture: true })
    }
  }, [key, scroller, ready])
}

/** The page's own scroll position, for the list view: restored when the page comes back. */
function useRememberedPageScroll(key: string) {
  useEffect(() => {
    // After the router's own scroll handling for the navigation, which would put it back at the top.
    const restore = requestAnimationFrame(() => {
      const top = readScroll(key)?.top
      if (top) window.scrollTo(0, top)
    })
    let pending = 0
    const save = () => {
      cancelAnimationFrame(pending)
      pending = requestAnimationFrame(() => writeScroll(key, { top: window.scrollY }))
    }
    window.addEventListener('scroll', save, { passive: true })
    return () => {
      cancelAnimationFrame(restore)
      cancelAnimationFrame(pending)
      window.removeEventListener('scroll', save)
    }
  }, [key])
}

/**
 * The previous and next stage buttons of the board, shown in the page header while the board scrolls
 * sideways (desktop only; a phone picks the stage in its own select). Each steps the scroller one
 * column left or right.
 */
export function StageScroll({ scroller }: { scroller: RefObject<HTMLDivElement | null> }) {
  const { t } = useTranslation()
  const edges = useScrollEdges(scroller)
  // One column (w-72) plus the gap (gap-3), landing on a column's left edge.
  const step = (dir: -1 | 1) => {
    const el = scroller.current
    if (!el) return
    const col = 288 + 12
    el.scrollTo({ left: (Math.round(el.scrollLeft / col) + dir) * col, behavior: 'smooth' })
  }
  if (!edges.left && !edges.right) return null
  return (
    <div className="hidden gap-1 md:flex">
      {/* The label is on the wrapper: a disabled button takes no pointer, so shows no tooltip. */}
      <Tip content={t('ticketBoard.previousStage')}>
        <span className="inline-flex">
          <Button
            variant="outline"
            size="icon"
            disabled={!edges.left}
            onClick={() => step(-1)}
            aria-label={t('ticketBoard.previousStage')}
          >
            <ChevronLeft />
          </Button>
        </span>
      </Tip>
      <Tip content={t('ticketBoard.nextStage')}>
        <span className="inline-flex">
          <Button
            variant="outline"
            size="icon"
            disabled={!edges.right}
            onClick={() => step(1)}
            aria-label={t('ticketBoard.nextStage')}
          >
            <ChevronRight />
          </Button>
        </span>
      </Tip>
    </div>
  )
}

/** Whether a sideways scroller has more to show on its left and on its right. */
function useScrollEdges(ref: React.RefObject<HTMLDivElement | null>) {
  const [edges, setEdges] = useState({ left: false, right: false })
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const update = () =>
      setEdges({ left: el.scrollLeft > 1, right: el.scrollLeft + el.clientWidth < el.scrollWidth - 1 })
    update()
    el.addEventListener('scroll', update, { passive: true })
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => {
      el.removeEventListener('scroll', update)
      ro.disconnect()
    }
  }, [ref])
  return edges
}

/** A ticket's lanes: how many are done, "1/4 done"; in the tooltip how many are in each stage. */
function LaneCount({
  lanes,
  stages,
  className = '',
}: {
  lanes: TicketRow['lanes']
  stages: StageLike[]
  className?: string
}) {
  const { t } = useTranslation()
  const inKind = (kind: StageLike['kind']) =>
    stages.reduce((n, s) => n + (s.kind === kind ? (lanes.byStage[s.key] ?? 0) : 0), 0)
  const each = stages
    .filter((s) => lanes.byStage[s.key])
    .map((s) => t('ticketBoard.laneStage', { count: lanes.byStage[s.key], stage: s.name.toLowerCase() }))
  const all = [t('ticketBoard.lanes', { count: lanes.total }), ...each].join(' · ')
  return (
    <Tip content={all}>
      <span
        data-testid="lane-count"
        className={`inline-flex w-fit items-center gap-1 text-xs tabular-nums text-muted-foreground ${className}`}
      >
        <Layers className="size-3 shrink-0" aria-hidden />
        {t('ticketPage.lanesProgress', { done: inKind('done'), total: lanes.total - inKind('cancelled') })}
        <span className="sr-only">{all}</span>
      </span>
    </Tip>
  )
}

export function Progress({ rollup, className = '' }: { rollup: TicketRow['rollup']; className?: string }) {
  return (
    <div className={`flex items-center gap-2 ${className}`}>
      <div className="h-1 flex-1 overflow-hidden rounded-full bg-muted forced-colors:outline">
        <div
          className="h-full bg-primary forced-colors:bg-[CanvasText]"
          style={{ width: `${(100 * rollup.done) / rollup.total}%` }}
        />
      </div>
      <span className="text-xs tabular-nums text-muted-foreground">
        {rollup.done}/{rollup.total}
      </span>
    </div>
  )
}

/** Where a search found a ticket in its content, and the words around it. */
function SearchHit({ ticket }: { ticket: TicketRow }) {
  const { t } = useTranslation()
  if (!ticket.snippet || !ticket.match) return null
  const where = {
    id: '',
    title: '',
    body: t('ticketBoard.hitInstructions'),
    post: t('ticketBoard.hitPost'),
    reply: t('ticketBoard.hitReply'),
  }[ticket.match]
  return (
    <Tip
      interactive
      content={
        <span>
          {where}: <Markdown inline>{ticket.snippet}</Markdown>
        </span>
      }
    >
      <div className="mt-1 text-xs break-words text-muted-foreground" data-testid="search-hit">
        <span className="font-medium">{where}:</span>{' '}
        <Markdown inline links="text">
          {ticket.snippet}
        </Markdown>
      </div>
    </Tip>
  )
}

/**
 * The same tickets as rows, stage by stage in board order, each stage in its column's order (placed
 * first, then newest first), like the lanes list. The rows of a search put the tickets found by name
 * first.
 */
export function TicketList({
  scopeId,
  view,
  items,
  empty,
}: {
  scopeId: string
  view: ScopeView
  items: TicketRow[]
  /** What stands in its place with no ticket to list. */
  empty: ReactNode
}) {
  const { t: tr } = useTranslation()
  useRememberedPageScroll(`features.list.${scopeId}`)
  const stageIndex = (t: TicketRow) => {
    const column = columnOf(view.columns, t)
    return column ? view.columns.indexOf(column) : view.columns.length
  }
  const rows = [...items].sort(
    (a, b) =>
      nameFirst(a) - nameFirst(b) ||
      stageIndex(a) - stageIndex(b) ||
      columnOrder(a, b) ||
      a.projectId - b.projectId,
  )
  // The rows arrive one after the other the first time, and travel when their order changes.
  const list = useRef<HTMLUListElement>(null)
  const stagger = useStagger(list, rows.length > 0)
  useFlip(list, rows.map((t) => t.id).join(','))
  if (!rows.length) return empty
  return (
    <ul ref={list} data-motion-stagger={stagger || undefined} className="divide-y rounded-lg border">
      {rows.map((t) => {
        const stages = view.stagesOf(t.projectId)
        const stage = stageOf(stages, t.status)
        const work = timelineFromActivity(t.activity, t.stalled, hasWork(stage.kind))
        return (
          <RowProject key={t.id} value={t.projectId}>
            <li
              data-flip={t.id}
              className="transition-colors first:rounded-t-lg last:rounded-b-lg hover:bg-muted/50"
            >
              <Link
                to="/projects/$id/features/$ticketId"
                params={{ id: String(t.projectId), ticketId: String(t.id) }}
                className="flex min-w-0 items-start gap-3 px-3 py-2.5"
              >
                <Tip content={stage.name}>
                  <span
                    className={`mt-px w-20 shrink-0 truncate rounded px-1.5 py-0.5 text-center text-[11px] font-medium ${stageBadge(stage)}`}
                  >
                    {stage.name}
                  </span>
                </Tip>
                <div className="min-w-0 flex-1">
                  <div className="text-sm leading-snug wrap-anywhere">
                    <span className="text-muted-foreground">#{t.id}</span>{' '}
                    <span className={stage.kind === 'cancelled' ? 'text-muted-foreground line-through' : ''}>
                      {t.title}
                    </span>
                    {ROOM}
                    <WorkLine
                      timeline={work}
                      stage={stallStage(stages, t.status)}
                      variant="badge"
                      told={stage.kind === 'blocked' || stage.kind === 'review'}
                      className="mr-2 align-[1px]"
                    />
                    {t.tags.length > 0 && (
                      <span className="mr-2 inline-flex flex-wrap gap-1 align-[1px]">
                        {[...t.tags].sort(compareTags).map((tag) => (
                          <Tag key={tag} tag={tag} />
                        ))}
                      </span>
                    )}
                    <NeedsBadge needs={t.needs} className="align-[1px]" />
                  </div>
                  <RowProjectName name={view.nameOf(t.projectId)} className="mt-0.5" />
                  {t.parent && (
                    <div data-testid="row-parent" className="mt-0.5 truncate text-xs text-muted-foreground">
                      {tr('overview.laneOf', { id: t.parent.id })} {t.parent.title}
                    </div>
                  )}
                  {t.lanes.total > 0 && (
                    <div data-testid="row-meta" className="mt-1">
                      <LaneCount lanes={t.lanes} stages={stages} />
                    </div>
                  )}
                  <SearchHit ticket={t} />
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1 text-xs tabular-nums text-muted-foreground">
                  {t.rollup.done > 0 && (
                    <span>
                      {t.rollup.done}/{t.rollup.total}
                    </span>
                  )}
                  <span data-testid="row-time">{ago(t.updatedAt)}</span>
                </div>
              </Link>
            </li>
          </RowProject>
        )
      })}
    </ul>
  )
}

/**
 * Archived tickets, last archived first (the ones a search found by name before the others), each with
 * who put it away and when, and Restore.
 */
export function ArchivedList({
  view,
  items,
  onRestore,
  restoring,
}: {
  view: ScopeView
  items: TicketRow[]
  onRestore: (ticketId: number) => void
  /** The ticket being restored right now, if any. */
  restoring?: number
}) {
  const { t: tr } = useTranslation()
  const rows = [...items].sort(
    (a, b) => nameFirst(a) - nameFirst(b) || (b.archivedAt ?? '').localeCompare(a.archivedAt ?? ''),
  )
  if (!rows.length) return <Empty>{tr('ticketBoard.nothingArchived')}</Empty>
  return (
    <ul className="divide-y rounded-lg border">
      {rows.map((t) => {
        const stage = stageOf(view.stagesOf(t.projectId), t.status)
        return (
          <RowProject key={t.id} value={t.projectId}>
            <li className="relative flex min-w-0 items-center gap-3 pr-3 transition-colors first:rounded-t-lg last:rounded-b-lg hover:bg-muted/50">
              <div className="min-w-0 flex-1 py-2.5 pl-3">
                {/* The link lies over the whole row; what has a tooltip of its own stands above it, to be hovered or tapped. */}
                <Link
                  to="/projects/$id/features/$ticketId"
                  params={{ id: String(t.projectId), ticketId: String(t.id) }}
                  className="flex items-start gap-3 after:absolute after:inset-0"
                >
                  <Tip content={stage.name}>
                    <span
                      className={`relative z-1 mt-px w-20 shrink-0 truncate rounded px-1.5 py-0.5 text-center text-[11px] font-medium ${stageBadge(stage)}`}
                    >
                      {stage.name}
                    </span>
                  </Tip>
                  <div className="min-w-0 flex-1">
                    <div className="text-sm leading-snug wrap-anywhere">
                      <span className="text-muted-foreground">#{t.id}</span>{' '}
                      <span
                        className={stage.kind === 'cancelled' ? 'text-muted-foreground line-through' : ''}
                      >
                        {t.title}
                      </span>
                      {ROOM}
                      {t.tags.length > 0 && (
                        <span className="mr-2 inline-flex flex-wrap gap-1 align-[1px]">
                          {[...t.tags].sort(compareTags).map((tag) => (
                            <Tag key={tag} tag={tag} />
                          ))}
                        </span>
                      )}
                    </div>
                    <RowProjectName name={view.nameOf(t.projectId)} className="mt-0.5 flex" />
                    {t.parent && (
                      <div data-testid="row-parent" className="mt-0.5 truncate text-xs text-muted-foreground">
                        {tr('overview.laneOf', { id: t.parent.id })} {t.parent.title}
                      </div>
                    )}
                  </div>
                </Link>
                {/* Under the title: past the stage and the gap after it. */}
                <div className="ml-23">
                  <div className="relative z-1 mt-1 flex w-fit flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                    {t.archivedAt && (
                      <Tip
                        content={
                          t.archivedBy
                            ? tr('ticketPage.summaryBy', { name: t.archivedBy, when: stamp(t.archivedAt) })
                            : stamp(t.archivedAt)
                        }
                      >
                        <span>{ago(t.archivedAt)}</span>
                      </Tip>
                    )}
                    {t.lanes.total > 0 && <LaneCount lanes={t.lanes} stages={view.stagesOf(t.projectId)} />}
                  </div>
                  <SearchHit ticket={t} />
                </div>
              </div>
              {!t.parent && (
                // On a phone only its icon: the word would take a quarter of the row from the title.
                <Tip content={tr('ticketBoard.restore')}>
                  <Button
                    variant="outline"
                    size="sm"
                    className="relative z-1 max-sm:w-8 max-sm:px-0"
                    aria-label={named(tr('ticketBoard.restore'), `#${t.id}`)}
                    disabled={restoring === t.id}
                    onClick={() => onRestore(t.id)}
                  >
                    <ArchiveRestore /> <span className="max-sm:sr-only">{tr('ticketBoard.restore')}</span>
                  </Button>
                </Tip>
              )}
            </li>
          </RowProject>
        )
      })}
    </ul>
  )
}
