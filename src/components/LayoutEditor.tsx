import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ArrowLeftToLine,
  ArrowRightToLine,
  ArrowDown,
  ArrowUp,
  GripVertical,
  LayoutDashboard,
  Lock,
  PanelLeft,
  SquareKanban,
} from 'lucide-react'
import { type DragEvent, type ReactNode, useEffect, useRef, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { LAYOUT_ICONS } from '#/components/layoutIcons'
import { ResetToDefault, toastSaved } from '#/components/ResetToDefault'
import { SaveState } from '#/components/SaveState'
import { SECTION_TITLE, TitleTip } from '#/components/TitleTip'
import { Button } from '#/components/ui/button'
import { Switch } from '#/components/ui/switch'
import { Tip } from '#/components/ui/tooltip'
import { errorMessage, get, type Me, patch } from '#/lib/api'
import { type Kind, kindHas } from '#/lib/kinds'
import {
  type Layout,
  type LayoutArea,
  type LayoutId,
  type LayoutItem,
  allowedAreas,
  hiddenPages,
  inArea,
  layoutLabel,
  layoutLocked,
  mergeLayout,
  moveInLayout,
  sameLayout,
} from '#/lib/layout'
import { forgetShownPages } from '#/lib/needsYou'
import { useUnsaved } from '#/lib/unsaved'
import { useEdited } from '#/lib/useEdited'
import { cn } from '#/lib/utils'

/** How each area reads in the editor: the key of its list's name, and of the words that place an element in it. */
const AREAS = {
  nav: { name: 'layoutEditor.area.nav', where: 'layoutEditor.where.nav' },
  overview: { name: 'layoutEditor.area.overview', where: 'layoutEditor.where.overview' },
  'ticket.main': { name: 'layoutEditor.area.ticketMain', where: 'layoutEditor.where.ticket' },
  'ticket.side': { name: 'layoutEditor.area.ticketSide', where: 'layoutEditor.where.ticket' },
} as const satisfies Record<LayoutArea, { name: string; where: string }>

/** A control of a tile, as the focus follows a moved tile to it. */
type Control = 'up' | 'down' | 'column'

/** Where a dragged tile would land: before the `index`th tile of `area` (its length: at the end). */
type DropPoint = { area: LayoutArea; index: number }

/**
 * The project's layout, edited on a small picture of what it arranges: the project's menu, its
 * Overview's cards and a ticket page's two columns. Each element is a tile: its switch shows or hides
 * it, dragging it (or its arrows) moves it, and a ticket section goes to the other column by drag or
 * by its column button. Locked elements move but always show. Nothing applies until Save; Reset to
 * default saves the defaults at once, as the other sections of this page do. A page or a section the
 * project's kinds do not have has no tile: its place is kept for the day they do.
 */
export function LayoutEditor({
  projectId,
  saved,
  kinds,
  lead,
}: {
  projectId: string
  saved: Layout
  kinds: readonly Kind[]
  lead: Kind
}) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const [items, setItems] = useEdited(saved, sameLayout)
  const dirty = !sameLayout(items, saved)
  const { data: me } = useQuery({ queryKey: ['me'], queryFn: () => get<Me>('/api/me'), staleTime: Infinity })
  const save = useMutation({
    // `from`: the editor's tiles as they were when Save or Reset was pressed; `was`: the layout saved before.
    mutationFn: ({ layout }: { layout: Layout | null; from: Layout; was: Layout }) =>
      patch<{ layout: Layout }>(`/api/projects/${projectId}`, { layout }),
    onSuccess: async (row, { layout, from, was }) => {
      // The tiles take the saved layout only if nothing was edited while it saved: an edit made
      // meanwhile stays, as an unsaved change against the layout now saved (the `saved` the refetch
      // below brings).
      setItems((now) => (sameLayout(now, from) ? row.layout : now))
      // A menu page the save shows again: the entries this browser opened while it was hidden show again.
      const hiddenNow = hiddenPages(mergeLayout(row.layout))
      const shown = [...hiddenPages(mergeLayout(was))].filter((page) => !hiddenNow.has(page))
      if (me && shown.length) forgetShownPages(me.actor, shown)
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['project', projectId] }),
        // The project list's open PR counts, in the switcher and the Manage projects dialog.
        qc.invalidateQueries({ queryKey: ['projects'] }),
        // The Agents at work card of the project: a hidden PR decision's pet leaves it at once.
        qc.invalidateQueries({ queryKey: ['live-work', Number(projectId)] }),
        // The Overview's cards, on the project's Overview and on Home.
        qc.invalidateQueries({ queryKey: ['summary'] }),
        // The alerts a hidden or shown menu page changes: the report banner and the notification feed.
        qc.invalidateQueries({ queryKey: ['report-due'] }),
        qc.invalidateQueries({ queryKey: ['notifications'] }),
      ])
      // A reset replaces what was made by hand: its toast offers that back.
      const replaced = layout === null && !sameLayout(was, row.layout)
      toastSaved(
        t,
        replaced ? () => save.mutate({ layout: was, from: row.layout, was: row.layout }) : undefined,
      )
    },
    onError: (err) => toast.error(errorMessage(err)),
  })
  useUnsaved(t('layoutEditor.title'), dirty && !save.isPending)

  const root = useRef<HTMLDivElement>(null)
  // After a move, the control to focus on the moved tile: the same one, or the other arrow when the
  // tile reached the end that turns this one off.
  const [focusAfterMove, setFocusAfterMove] = useState<{ id: LayoutId; control: Control } | null>(null)
  useEffect(() => {
    if (!focusAfterMove) return
    const { id, control } = focusAfterMove
    const find = (c: Control) =>
      root.current?.querySelector<HTMLButtonElement>(`[data-control="${c}:${id}"]`) ?? null
    let el = find(control)
    if (!el || el.disabled) el = find(control === 'up' ? 'down' : control === 'down' ? 'up' : control)
    el?.focus()
    setFocusAfterMove(null)
  }, [focusAfterMove])

  const [dragging, setDragging] = useState<LayoutId | null>(null)
  const [drop, setDrop] = useState<DropPoint | null>(null)

  const tilesOf = (layout: Layout, area: LayoutArea) =>
    inArea(layout, area).filter((it) => kindHas(it.id, kinds))
  // `index` counts the tiles: the layout has the elements without one between them.
  const move = (id: LayoutId, area: LayoutArea, index: number, control?: Control) => {
    setItems((now) => {
      const all = inArea(now, area)
      const shown = tilesOf(now, area)
      const next = shown[index]
      const last = shown.at(-1)
      const at = next ? all.indexOf(next) : last ? all.indexOf(last) + 1 : all.length
      return moveInLayout(now, id, area, at)
    })
    if (control) setFocusAfterMove({ id, control })
  }
  const setHidden = (id: LayoutId, hidden: boolean) =>
    setItems((now) => now.map((it) => (it.id === id ? { ...it, hidden } : it)))

  const area = (a: LayoutArea, grid = false) => (
    <Area
      area={a}
      items={tilesOf(items, a)}
      grid={grid}
      dragging={dragging}
      drop={drop?.area === a ? drop.index : null}
      onDropPoint={(index) => setDrop(index === null ? null : { area: a, index })}
      onDrop={(id, index) => {
        move(id, a, index)
        setDragging(null)
        setDrop(null)
      }}
      tile={(it, i, n) => (
        <Tile
          key={it.id}
          item={it}
          lead={lead}
          index={i}
          count={n}
          dragged={dragging === it.id}
          dropBefore={drop?.area === a && drop.index === i}
          dropAfter={drop?.area === a && drop.index === n && i === n - 1}
          grid={grid}
          onHidden={(hidden) => setHidden(it.id, hidden)}
          onMove={(dir) => move(it.id, a, dir === 'up' ? i - 1 : i + 2, dir)}
          onColumn={
            allowedAreas(it.id).length > 1
              ? () => {
                  const other = allowedAreas(it.id).find((x) => x !== a)!
                  move(it.id, other, tilesOf(items, other).length, 'column')
                }
              : undefined
          }
          onDragStart={() => setDragging(it.id)}
          onDragEnd={() => {
            setDragging(null)
            setDrop(null)
          }}
        />
      )}
    />
  )

  return (
    <section id="layout" aria-label={t('layoutEditor.title')} className="max-w-5xl scroll-mt-16 space-y-3">
      <TitleTip
        heading={t('layoutEditor.title')}
        about={
          <Trans
            i18nKey="layoutEditor.description"
            components={{ lock: <Lock className="inline size-3 align-[-1px]" aria-hidden /> }}
          />
        }
        className={SECTION_TITLE}
      />
      <div ref={root} className="grid gap-4 xl:grid-cols-[20rem_minmax(0,1fr)]">
        <Panel icon={PanelLeft} name={t('layoutEditor.menu')} items={tilesOf(items, 'nav')}>
          {area('nav')}
        </Panel>
        <div className="min-w-0 space-y-4">
          <Panel icon={LayoutDashboard} name={t('layoutEditor.overview')} items={tilesOf(items, 'overview')}>
            {area('overview', true)}
          </Panel>
          <Panel
            icon={SquareKanban}
            name={t('layoutEditor.ticketPage')}
            items={[...tilesOf(items, 'ticket.main'), ...tilesOf(items, 'ticket.side')]}
          >
            {/* The ticket's title and controls stay where they are: a still bar above the columns. */}
            <div
              aria-hidden
              className="mb-2 flex items-center gap-2 rounded-md border border-dashed px-2 py-1.5"
            >
              <span className="h-2 w-28 rounded-full bg-muted-foreground/25" />
              <span className="ml-auto h-2 w-10 rounded-full bg-muted-foreground/15" />
              <span className="h-2 w-14 rounded-full bg-muted-foreground/15" />
            </div>
            <div className="grid gap-3 sm:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
              <Column label={t('layoutEditor.mainColumn')}>{area('ticket.main')}</Column>
              <Column label={t('layoutEditor.sideColumn')}>{area('ticket.side')}</Column>
            </div>
          </Panel>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2">
        <SaveState dirty={dirty} className="mr-auto" />
        <ResetToDefault
          disabled={save.isPending}
          onClick={() => save.mutate({ layout: null, from: items, was: saved })}
        />
        <Button
          type="button"
          size="sm"
          disabled={!dirty || save.isPending}
          onClick={() => save.mutate({ layout: items, from: items, was: saved })}
        >
          {save.isPending ? t('projectSettings.saving') : t('projectSettings.save')}
        </Button>
      </div>
    </section>
  )
}

/** One of the three pictures: a page's frame with its name and how many of its elements are hidden, if any. */
function Panel({
  icon: Icon,
  name,
  items,
  children,
}: {
  icon: typeof PanelLeft
  name: string
  items: LayoutItem[]
  children: ReactNode
}) {
  const { t } = useTranslation()
  const hidden = items.filter((it) => it.hidden).length
  return (
    <div className="min-w-0 rounded-xl border bg-muted/30 p-3 shadow-xs">
      <div className="mb-2 flex items-center gap-2 px-0.5 text-xs font-medium text-muted-foreground">
        <Icon className="size-3.5" />
        <span className="uppercase tracking-wide">{name}</span>
        {hidden > 0 && (
          <span className="ml-auto font-normal tabular-nums">
            {t('layoutEditor.hiddenCount', { count: hidden })}
          </span>
        )}
      </div>
      {children}
    </div>
  )
}

function Column({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="mb-1 px-1 text-[11px] text-muted-foreground">{label}</div>
      {children}
    </div>
  )
}

/**
 * An area's tiles, a drop target for the tiles that may go in it. The drop point is worked out from
 * the pointer: in a list, before the first tile whose middle is below it; in the Overview's grid, in
 * reading order (a row above it, or its own row left of it, comes first).
 */
function Area({
  area,
  items,
  grid,
  dragging,
  drop,
  onDropPoint,
  onDrop,
  tile,
}: {
  area: LayoutArea
  items: LayoutItem[]
  grid: boolean
  dragging: LayoutId | null
  drop: number | null
  onDropPoint: (index: number | null) => void
  onDrop: (id: LayoutId, index: number) => void
  tile: (item: LayoutItem, index: number, count: number) => ReactNode
}) {
  const { t } = useTranslation()
  const takes = dragging !== null && allowedAreas(dragging).includes(area)
  const pointAt = (e: DragEvent<HTMLElement>) => {
    const tiles = [...e.currentTarget.querySelectorAll<HTMLElement>(':scope > [data-tile]')]
    const { clientX: x, clientY: y } = e
    return tiles.filter((t) => {
      const r = t.getBoundingClientRect()
      if (!grid) return y > r.top + r.height / 2
      return y > r.bottom || (y >= r.top && x > r.left + r.width / 2)
    }).length
  }
  return (
    <ul
      aria-label={t(AREAS[area].name)}
      data-area={area}
      onDragOver={(e) => {
        if (!takes) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
        const index = pointAt(e)
        if (index !== drop) onDropPoint(index)
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) onDropPoint(null)
      }}
      onDrop={(e) => {
        if (!takes || !dragging) return
        e.preventDefault()
        onDrop(dragging, pointAt(e))
      }}
      className={cn(
        'min-h-12 rounded-lg p-1 transition-colors',
        grid ? 'grid grid-cols-1 gap-2 sm:grid-cols-2' : 'space-y-1.5',
        takes && 'bg-primary/5 outline-1 outline-primary/30 outline-dashed',
        drop !== null && 'bg-primary/10 outline-2 outline-primary/50',
        dragging !== null && !takes && 'opacity-60',
      )}
    >
      {items.map((it, i) => tile(it, i, items.length))}
      {!items.length && (
        <li className="flex h-10 items-center justify-center rounded-md border border-dashed text-xs text-muted-foreground">
          {takes ? t('layoutEditor.dropHere') : t('layoutEditor.empty')}
        </li>
      )}
    </ul>
  )
}

const iconButton =
  'inline-flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-30'

/** One element: drag it by itself, move it with its arrows, show or hide it with its switch. */
function Tile({
  item,
  lead,
  index,
  count,
  dragged,
  dropBefore,
  dropAfter,
  grid,
  onHidden,
  onMove,
  onColumn,
  onDragStart,
  onDragEnd,
}: {
  item: LayoutItem
  /** The project's lead kind: names the Ongoing page for its words. */
  lead: Kind
  index: number
  count: number
  dragged: boolean
  dropBefore: boolean
  dropAfter: boolean
  grid: boolean
  onHidden: (hidden: boolean) => void
  onMove: (dir: 'up' | 'down') => void
  /** Moves a ticket section to the other column; absent for the elements that have one area. */
  onColumn?: () => void
  onDragStart: () => void
  onDragEnd: () => void
}) {
  const { t } = useTranslation()
  const name = layoutLabel(item.id, t, lead)
  const locked = layoutLocked(item.id, t)
  const Icon = LAYOUT_ICONS[item.id]
  const where = t(AREAS[item.area].where)
  const toSide = item.area === 'ticket.main'
  // The drop line sits in the gap beside the tile: above or below it in a list, left or right in the grid.
  const line = (end: boolean) => (
    <span
      aria-hidden
      className={cn(
        'pointer-events-none absolute rounded-full bg-primary',
        grid
          ? cn('inset-y-1 w-0.5', end ? '-right-[5px]' : '-left-[5px]')
          : cn('inset-x-1 h-0.5', end ? '-bottom-[4px]' : '-top-[4px]'),
      )}
    />
  )
  return (
    <li
      data-tile
      data-hidden={item.hidden || undefined}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = 'move'
        e.dataTransfer.setData('text/plain', name)
        onDragStart()
      }}
      onDragEnd={onDragEnd}
      className={cn(
        'group relative flex cursor-grab flex-wrap items-center gap-x-1.5 gap-y-1 rounded-md border bg-card px-1.5 py-1.5 text-sm shadow-xs transition-[opacity,background-color] active:cursor-grabbing',
        // The Overview's cards and the ticket's activity are big on the page: a little taller here.
        grid && 'min-h-14',
        item.id === 'overview.carryingOver' && 'sm:col-span-2',
        item.id === 'ticket.activity' && 'min-h-16',
        item.hidden && 'border-dashed bg-transparent shadow-none',
        dragged && 'opacity-40',
      )}
    >
      {dropBefore && line(false)}
      {dropAfter && line(true)}
      <span
        className={cn(
          // As wide as the name: beside a longer one the controls go to a line of their own, and the name is whole.
          'flex max-w-full min-w-[7rem] flex-auto items-center gap-1.5',
          item.hidden && 'text-muted-foreground',
        )}
      >
        <GripVertical aria-hidden className="size-3.5 shrink-0 text-muted-foreground/60" />
        <Icon
          aria-hidden
          className={cn('size-4 shrink-0', item.hidden ? 'opacity-50' : 'text-muted-foreground')}
        />
        <span
          className={cn(
            'min-w-0 wrap-break-word',
            item.hidden && 'line-through decoration-muted-foreground/60',
          )}
        >
          {name}
        </span>
        {locked && (
          <Tip content={locked}>
            <span className="inline-flex shrink-0">
              <Lock aria-hidden className="size-3 text-muted-foreground/70" />
            </span>
          </Tip>
        )}
      </span>
      <span className="ml-auto flex shrink-0 items-center gap-0.5">
        <Tip content={t('layoutEditor.moveUp')}>
          <span className="inline-flex">
            <button
              type="button"
              data-control={`up:${item.id}`}
              className={iconButton}
              disabled={index === 0}
              onClick={() => onMove('up')}
              aria-label={t('layoutEditor.moveUpIn', { name, where })}
            >
              <ArrowUp className="size-3.5" />
            </button>
          </span>
        </Tip>
        <Tip content={t('layoutEditor.moveDown')}>
          <span className="inline-flex">
            <button
              type="button"
              data-control={`down:${item.id}`}
              className={iconButton}
              disabled={index === count - 1}
              onClick={() => onMove('down')}
              aria-label={t('layoutEditor.moveDownIn', { name, where })}
            >
              <ArrowDown className="size-3.5" />
            </button>
          </span>
        </Tip>
        {onColumn && (
          <Tip content={toSide ? t('layoutEditor.toSideTip') : t('layoutEditor.toMainTip')}>
            <button
              type="button"
              data-control={`column:${item.id}`}
              className={iconButton}
              onClick={onColumn}
              aria-label={toSide ? t('layoutEditor.toSide', { name }) : t('layoutEditor.toMain', { name })}
            >
              {toSide ? <ArrowRightToLine className="size-3.5" /> : <ArrowLeftToLine className="size-3.5" />}
            </button>
          </Tip>
        )}
        <Tip
          content={
            locked
              ? t('layoutEditor.alwaysShown', { reason: locked.toLowerCase() })
              : item.hidden
                ? t('layoutEditor.show')
                : t('layoutEditor.hide')
          }
        >
          {/* A wrapper, so a disabled switch still has its tooltip. */}
          <span className="ml-1 inline-flex">
            <Switch
              size="sm"
              checked={!item.hidden}
              disabled={!!locked}
              onCheckedChange={(on) => onHidden(!on)}
              aria-label={t('layoutEditor.showIn', { name, where })}
              // Its touch area ends before the arrow beside it: a press on the arrow's edge hid the page.
              className="after:-left-1"
            />
          </span>
        </Tip>
      </span>
    </li>
  )
}
