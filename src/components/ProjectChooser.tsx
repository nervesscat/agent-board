import { Check, ChevronsUpDown, Plus, Search, Settings2 } from 'lucide-react'
import { type KeyboardEvent, type ReactNode, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '#/components/ui/button'
import { Checkbox } from '#/components/ui/checkbox'
import { Input } from '#/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '#/components/ui/popover'
import { Tip } from '#/components/ui/tooltip'
import type { ProjectRow } from '#/lib/api'
import { type Scope, formatScope, inScope, onlyProject, projectsIn, toggleProject } from '#/lib/scope'
import { cn } from '#/lib/utils'

/** More projects than this get a search field over them. */
const SEARCH_FROM = 8

const ROW =
  'flex min-h-8 w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset max-sm:min-h-11'

/** Scrolls the list, and nothing around it, to its first ticked box. Runs as the list opens. */
function showPicked(list: HTMLDivElement | null) {
  const row = list?.querySelector('[data-checked]')?.closest<HTMLElement>('[data-row]')
  if (!list || !row) return
  const below = row.getBoundingClientRect().bottom - list.getBoundingClientRect().bottom
  if (below > 0) list.scrollTop += below + row.offsetHeight
}

/**
 * The list of projects in the top bar. A name picks that project alone and closes the list; the box beside it
 * adds or takes that one and the list stays open; All projects is one row. The button says what is picked.
 */
export function ProjectChooser({
  projects,
  scope,
  settled,
  onPick,
  onNew,
  onManage,
}: {
  projects: readonly ProjectRow[] | undefined
  /** What is picked; null for nothing yet. */
  scope: Scope | null
  /** What is picked is known: until then the button is blank, at the width of a name. */
  settled: boolean
  /** `step`: 0 for a pick that closes the list, else which tick it is of this opening of the list, from 1. */
  onPick: (scope: Scope, step: number) => void
  onNew: () => void
  onManage: () => void
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  // What the ticks of this opening made: the address follows a moment later, and the next tick builds on this.
  const [ticked, setTicked] = useState<Scope | null>(null)
  const ticks = useRef(0)
  const namesId = useId()
  const all = projects ?? []
  const shownScope = (open && ticked) || scope
  const picked = projectsIn(shownScope, all)
  const only = onlyProject(shownScope)
  const everything = shownScope?.kind === 'all'

  const change = (next: boolean) => {
    if (next) {
      setQuery('')
      setTicked(null)
      ticks.current = 0
    }
    setOpen(next)
  }
  const pick = (next: Scope) => {
    setOpen(false)
    // After ticks, the pick is one more step of the same opening.
    onPick(next, ticks.current ? ticks.current + 1 : 0)
  }
  const tick = (id: number) => {
    const next = toggleProject(shownScope, id, all)
    if (!next || (shownScope && formatScope(next) === formatScope(shownScope))) return
    setTicked(next)
    ticks.current += 1
    onPick(next, ticks.current)
  }

  const label: ReactNode = !settled
    ? undefined
    : everything
      ? t('projectSwitcher.all')
      : picked.length
        ? picked[0]!.name
        : scope === null
          ? t('projectSwitcher.select')
          : undefined
  const more = settled && !everything && picked.length > 1 ? picked.length - 1 : 0
  const names = everything ? t('projectSwitcher.all') : picked.map((p) => p.name).join(', ')
  const needle = query.trim().toLowerCase()
  const found = needle ? all.filter((p) => p.name.toLowerCase().includes(needle)) : all

  // Up and down go through the rows, left and right between a row's box and its name.
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const column = { ArrowUp: null, ArrowDown: null, ArrowLeft: 'box', ArrowRight: 'name' }[e.key]
    if (column === undefined) return
    const at = document.activeElement as HTMLElement | null
    const typing = at instanceof HTMLInputElement && at.type === 'search'
    if (typing && e.key !== 'ArrowDown') return
    const row = at?.closest('[data-row]')
    if (column) {
      const target = row?.querySelector<HTMLElement>(`[data-cell="${column}"]`)
      if (!target) return
      e.preventDefault()
      target.focus()
      return
    }
    e.preventDefault()
    const rows = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-row]')]
    if (!rows.length) return
    const from = row ? rows.indexOf(row as HTMLElement) : -1
    const to = rows[(from + (e.key === 'ArrowDown' ? 1 : from < 0 ? 0 : -1) + rows.length) % rows.length]!
    const cell = at?.closest<HTMLElement>('[data-cell]')?.dataset.cell ?? 'name'
    ;(to.querySelector<HTMLElement>(`[data-cell="${cell}"]`) ?? to).focus()
  }

  return (
    <Popover open={open} onOpenChange={change}>
      <Tip content={settled && names ? names : t('projectSwitcher.select')}>
        <PopoverTrigger
          render={
            <Button
              variant="outline"
              size="sm"
              style={{ minWidth: 0 }}
              className="min-w-0 shrink justify-between font-normal max-sm:relative max-sm:before:absolute max-sm:before:-inset-y-2 max-sm:before:inset-x-0 sm:w-44"
            />
          }
          aria-label={t('projectSwitcher.project')}
          aria-describedby={namesId}
        >
          {/* Empty until the choice is known, at the width of a name: the button does not change size. */}
          <span className="flex min-w-0 items-baseline gap-1 overflow-hidden">
            <span className={cn('min-w-0 truncate', scope === null && 'text-muted-foreground')}>
              {label ?? <span className="inline-block w-24 max-w-full" />}
            </span>
            {more > 0 && <span className="shrink-0 text-muted-foreground tabular-nums">+{more}</span>}
          </span>
          {/* On the narrowest phones the name has its room. */}
          <ChevronsUpDown className="text-muted-foreground max-[389px]:hidden" />
        </PopoverTrigger>
      </Tip>
      <span id={namesId} className="sr-only">
        {settled ? names : ''}
      </span>
      <PopoverContent
        align="start"
        positionMethod="fixed"
        aria-label={t('projectSwitcher.projects')}
        className="max-h-(--available-height) w-72 max-w-[calc(100vw-1rem)] gap-0 overflow-y-auto p-1"
        onKeyDown={onKeyDown}
      >
        {all.length >= SEARCH_FROM && (
          <div className="mb-1 flex shrink-0 items-center gap-2 border-b px-2 focus-within:border-ring">
            <Search aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            <Input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label={t('projectSwitcher.search')}
              placeholder={t('projectSwitcher.search')}
              className="h-9 rounded-none border-0 bg-transparent px-0 focus-visible:ring-0 max-sm:h-11 dark:bg-transparent [&::-webkit-search-cancel-button]:hidden"
            />
          </div>
        )}
        {all.length > 0 && !needle && (
          <button
            type="button"
            data-row
            className={cn(ROW, 'shrink-0')}
            aria-current={everything || undefined}
            onClick={() => pick({ kind: 'all' })}
          >
            <Check className={cn('size-4 shrink-0', !everything && 'invisible')} />
            <span className="truncate">{t('projectSwitcher.all')}</span>
          </button>
        )}
        {all.length > 0 && (
          <div
            // Opened, it shows the first one picked, wherever it is among many.
            ref={showPicked}
            role="group"
            aria-label={t('projectSwitcher.projects')}
            className="max-h-80 min-h-11 overflow-x-hidden overflow-y-auto overscroll-contain"
          >
            {found.map((p) => {
              const on = inScope(shownScope, p.id)
              const last = on && (only === p.id || all.length === 1)
              const box = (
                <Checkbox
                  data-cell="box"
                  aria-label={t('projectSwitcher.include', { name: p.name })}
                  checked={on}
                  // The last one stays, and says why: a disabled box would take no focus, so nobody would hear it.
                  aria-disabled={last || undefined}
                  onCheckedChange={() => !last && tick(p.id)}
                  className="after:-inset-2 aria-disabled:cursor-not-allowed aria-disabled:opacity-50 max-sm:after:-inset-3.5"
                />
              )
              return (
                <div key={p.id} data-row className="flex items-center">
                  <span className="flex size-8 shrink-0 items-center justify-center max-sm:size-11">
                    {last ? <Tip content={t('projectSwitcher.lastOne')}>{box}</Tip> : box}
                  </span>
                  <button
                    type="button"
                    data-cell="name"
                    className={cn(ROW, 'pl-1')}
                    aria-current={only === p.id || undefined}
                    onClick={() => pick({ kind: 'some', ids: [p.id] })}
                  >
                    <span className="truncate">{p.name}</span>
                    <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                      {t('projectSwitcher.repos', { count: p.repos.length })}
                    </span>
                  </button>
                </div>
              )
            })}
            {!found.length && (
              <p role="status" className="px-2 py-3 text-sm text-muted-foreground">
                {t('projectSwitcher.noMatch')}
              </p>
            )}
          </div>
        )}
        {all.length > 0 && <div className="-mx-1 my-1 h-px shrink-0 bg-border" />}
        <button
          type="button"
          data-row
          className={cn(ROW, 'shrink-0')}
          onClick={() => {
            setOpen(false)
            onNew()
          }}
        >
          <Plus className="size-4 shrink-0" /> {t('projectSwitcher.newProject')}
        </button>
        {all.length > 0 && (
          <button
            type="button"
            data-row
            className={cn(ROW, 'shrink-0')}
            onClick={() => {
              setOpen(false)
              onManage()
            }}
          >
            <Settings2 className="size-4 shrink-0" /> {t('projectSwitcher.manage')}
          </button>
        )}
      </PopoverContent>
    </Popover>
  )
}
