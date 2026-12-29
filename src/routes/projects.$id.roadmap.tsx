import { useQuery } from '@tanstack/react-query'
import { Link, createFileRoute, redirect } from '@tanstack/react-router'
import { Check, ChevronDown, Search, SlidersHorizontal, X } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'

import { Actor } from '#/components/Actor'
import { ChipTabs } from '#/components/Chips'
import { DatePicker } from '#/components/DatePicker'
import { DelayedLoading } from '#/components/Loading'
import { Markdown } from '#/components/Markdown'
import { Empty } from '#/components/Empty'
import { LeftOut, RowProjectName, ScopeErrors } from '#/components/Scope'
import { Button } from '#/components/ui/button'
import { Checkbox } from '#/components/ui/checkbox'
import { Input } from '#/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '#/components/ui/popover'
import { Skeleton } from '#/components/ui/skeleton'
import { Tip } from '#/components/ui/tooltip'
import { errorMessage, get, type RoadmapTicket } from '#/lib/api'
import { COMPLEXITIES, type Complexity } from '#/lib/constants'
import { type Listing, headOf, itemsOf } from '#/lib/combined'
import { RowProject } from '#/lib/project'
import { columnOf } from '#/lib/scopeStages'
import { useScopeView } from '#/lib/scopeView'
import { forget, recall, recallJson, rememberJson, useRestoreOnArrival } from '#/lib/remembered'
import { ROADMAP_KINDS, type Step, type StepGroup, type StepState, stepCounts, timeline } from '#/lib/roadmap'
import {
  type Choice,
  type Field,
  type FilterRow,
  NO_CHOICE,
  SHOWS,
  type Show,
  UNASSIGNED,
  UPDATED,
  activeFields,
  assigneeOptions,
  choiceOf,
  facetCounts,
  filterTree,
  hasChoiceParams,
  isDefault,
  isFiltering,
  keepOrder,
  knownChoice,
  localDay,
  paramsOf,
  searchText,
  savedChoice,
  tagOptions,
} from '#/lib/roadmapFilter'
import { STAGE_DOT, type StageLike, stageBadge, stageOf } from '#/lib/stages'
import { useHydrated } from '#/lib/useHydrated'

// A text param. A value spelled as a number (`?repo=3`, `?tag=2024`, `?q=12`) reads as a number (see parseSearch in
// src/lib/searchParams.ts), which a plain string would refuse: the param would be dropped, and the page redirected
// without it. So a number is taken back to its text. Anything else (a JSON array, object, boolean) is no value, as the
// features page reads it: z.coerce.string() would have turned `{"a":1}` into the search "[object Object]".
const TEXT = z.union([z.string(), z.number()]).transform(String).optional().catch(undefined)

// The Roadmap's choice is in the URL: ?show= is the preset the chips pick (every ticket, those with something
// blocked, or those in review), the fields are comma-separated lists (?stage=, ?tag=, ?who=, ?complexity=,
// ?repo=) or one value (?updated=, with ?from= and ?to= for a custom range), and ?q= is the search. The choice
// (all but the search) is remembered per project, for a visit whose URL names none of it.
export const Route = createFileRoute('/projects/$id/roadmap')({
  component: Roadmap,
  validateSearch: z.object({
    show: z.enum(SHOWS).optional().catch(undefined),
    stage: TEXT,
    tag: TEXT,
    who: TEXT,
    complexity: TEXT,
    repo: TEXT,
    updated: z.enum(UPDATED).optional().catch(undefined),
    from: TEXT,
    to: TEXT,
    q: TEXT.transform(searchText),
  }),
  // A visit whose URL names no choice takes the one this project last had, before the page draws. Replaced, so
  // Back does not return to the plain address. The server has no storage: it draws the plain address, and the
  // browser's own visit corrects it (see useRestoreOnArrival).
  beforeLoad: ({ params, search }) => {
    if (typeof window === 'undefined' || hasChoiceParams(search)) return
    const saved = storedChoice(params.id)
    if (saved)
      throw redirect({
        to: '/projects/$id/roadmap',
        params,
        search: (s) => paramsOf(saved, typeof s.q === 'string' ? s.q : undefined),
        replace: true,
      })
  },
})

const filtersKey = (projectId: string) => `roadmap.filters.${projectId}`
/** The key the Blocked / Needs review preset was remembered under before the whole choice was. Read once, not written. */
const presetKey = (projectId: string) => `roadmap.show.${projectId}`

/**
 * The choice this browser remembers for the project, if it is not the plain Roadmap. A choice stored under the
 * old preset key alone is read once: it becomes the choice (written under the new key), and the old key goes.
 */
function storedChoice(projectId: string): Choice | undefined {
  const saved = recallJson(filtersKey(projectId), savedChoice)
  if (saved) return saved
  const preset = recall(presetKey(projectId), SHOWS)
  if (preset === undefined) return undefined
  const migrated: Choice = { ...NO_CHOICE, show: preset }
  keepChoice(projectId, migrated)
  return isDefault(migrated) ? undefined : migrated
}

/** Remembers the choice as it now is in this browser; the plain one is forgotten. Only this key is written. */
function keepChoice(projectId: string, c: Choice) {
  forget(presetKey(projectId))
  if (isDefault(c)) forget(filtersKey(projectId))
  else rememberJson(filtersKey(projectId), c)
}

type Lane = RoadmapTicket['lanes'][number]
/** A ticket or a lane as the view draws it: its stage and its timeline worked out. */
type RoadmapItem = { row: RoadmapTicket | Lane; stage: StageLike; groups: StepGroup[] }
/** A row as the filter reads it: `status` is the column's key, `own` the stage's in the row's project. */
type Filtered<T> = T & { own: string }

/**
 * A remove or reset control's click, ignored when it is the second click of a double click (its detail is 2 or
 * more): the first click has done the thing, and the element under the pointer may now be another control, the
 * one a removed chip left room for. A keyboard press (Enter, Space) is a click of detail 0, so it always counts.
 */
const notRepeated = (run: () => void) => (e: React.MouseEvent) => {
  if (e.detail < 2) run()
}

const hasState = (b: RoadmapItem, state: StepState) =>
  b.groups.some((g) => g.steps.some((s) => s.state === state))
const isBlocked = (b: RoadmapItem) => b.stage.kind === 'blocked' || hasState(b, 'blocked')

/** The field's name in the words of the page (its panel label, its chip). */
const FIELD_NAME = {
  stage: 'roadmap.filters.stage',
  tag: 'roadmap.filters.tag',
  who: 'roadmap.filters.assignee',
  complexity: 'roadmap.filters.complexity',
  repo: 'roadmap.filters.repo',
  updated: 'roadmap.filters.updated',
} as const satisfies Record<Field, string>

function Roadmap() {
  const { t: tr } = useTranslation()
  const { id } = Route.useParams()
  const params = Route.useSearch()
  const navigate = Route.useNavigate()
  const parsed = choiceOf(params)
  // The server drew this page without the project (its stages, its repos): what the page draws from them is read
  // once it has hydrated, or a chip's name would differ from the server's text (React error #418).
  const hydrated = useHydrated()
  const view = useScopeView(id)
  const known = hydrated && view.ready
  // The stages to filter by: the project's, or those of several merged by name and kind.
  const stages = known ? view.columns : []
  // The stages and repos the address or the stored choice names that the project no longer has are not applied.
  const choice =
    known && stages.length
      ? knownChoice(parsed, { stages: stages.map((s) => s.key), repos: view.repos.map((r) => r.id) })
      : parsed
  const q = params.q ?? ''
  const now = new Date()
  // Every change of the fields or the preset: the URL holds it, and this browser remembers it (not the search).
  const change = (next: Partial<Choice>) => {
    const c = { ...choice, ...next }
    navigate({ search: (s) => ({ ...s, ...paramsOf(c, s.q) }), replace: true })
    keepChoice(id, c)
  }
  const search = (next: string) =>
    navigate({ search: (s) => ({ ...s, q: next || undefined }), replace: true })
  // A new search box on each reset: one still waiting to send its text (typed under 200 ms before) is unmounted, so
  // its timer is cleared and it does not send the text after the reset.
  const [searchEpoch, setSearchEpoch] = useState(0)
  // Where the focus goes when a chip is removed or Reset is used (see removeField and reset).
  const filterButton = useRef<HTMLButtonElement>(null)
  const chipButtons = useRef(new Map<Field, HTMLButtonElement>())
  const reset = () => {
    // The Filter button takes the focus first: the Reset (or the chip) that has it is about to go.
    filterButton.current?.focus()
    navigate({ search: (s) => ({ ...s, ...paramsOf(NO_CHOICE), q: undefined }), replace: true })
    keepChoice(id, NO_CHOICE)
    setSearchEpoch((n) => n + 1)
  }
  // A page loaded from the server (a full load of the address) is not redirected by beforeLoad: the stored
  // choice is put in the URL once the page has arrived, for that visit.
  useRestoreOnArrival(id, !hasChoiceParams(params), () => {
    const saved = storedChoice(id)
    if (saved) navigate({ search: (s) => ({ ...s, ...paramsOf(saved, s.q) }), replace: true })
  })
  const {
    data: answer,
    isLoading,
    error,
  } = useQuery({
    queryKey: ['roadmap', id],
    queryFn: () => get<Listing<RoadmapTicket>>(`/api/projects/${id}/roadmap`),
    refetchInterval: 10_000,
  })
  const head = headOf(answer)
  // A row is filtered by the column its stage is in, and shows its own project's stage.
  const inColumn = <T extends { status: string }>(row: T, projectId: number): Filtered<T> => ({
    ...row,
    own: row.status,
    status: columnOf(stages, { projectId, status: row.status })?.key ?? row.status,
  })
  const data = answer
    ? itemsOf(answer).map((t) => ({
        ...inColumn(t, t.projectId),
        lanes: t.lanes.map((l) => inColumn(l, t.projectId)),
      }))
    : undefined
  // The kind comes with the row (the server reads it from the project's stages), so Blocked, Needs review and the
  // counts do not wait for the project request; the project gives the stage's name and colour.
  const item = (row: Filtered<RoadmapTicket | Lane>, projectId: number): RoadmapItem => ({
    row,
    stage: { ...stageOf(known ? view.stagesOf(projectId) : [], row.own), kind: row.stageKind },
    groups: timeline(row.tasks),
  })
  const all = data ?? []
  const rows: FilterRow[] = all.flatMap((t) => [t, ...t.lanes])
  // The tickets the fields and the search leave, each with the lanes it shows; the preset picks among them.
  const kept = filterTree(all, choice, q, now)
  const tickets = kept.map(({ ticket, lanes }) => ({
    ...item(ticket, ticket.projectId),
    projectId: ticket.projectId,
    lanes: lanes.map((l) => item(l, ticket.projectId)),
  }))
  const blocked = tickets.filter((t) => isBlocked(t) || t.lanes.some(isBlocked))
  const review = tickets.filter((t) => t.stage.kind === 'review')
  const shown = choice.show === 'blocked' ? blocked : choice.show === 'review' ? review : tickets
  const every = shown.flatMap((t) => [t, ...t.lanes])
  const filtering = isFiltering(choice) || q.trim() !== ''
  // An en dash, not a 0, until the tickets are known: while they load, and while their request fails.
  const n = (count: number) => (data && !error ? count : '–')
  const stageOptions = stages.filter((s) => ROADMAP_KINDS.includes(s.kind))
  const repos = known ? view.repos : []
  // A stage or repo the project does not know (it is still loading, or its request failed) has no name yet: a stage
  // shows a dash, never its key, and a repo its id, so the chip still says what it filters by and can be removed.
  const valueOf = (field: Field): string => {
    switch (field) {
      case 'stage':
        return choice.stage.map((k) => stages.find((s) => s.key === k)?.name ?? '–').join(', ')
      case 'tag':
        return choice.tag.join(', ')
      case 'who':
        return choice.who.map((w) => (w === UNASSIGNED ? tr('roadmap.unassigned') : w)).join(', ')
      case 'complexity':
        return choice.complexity.map((c) => tr(`complexity.label.${c}`)).join(', ')
      case 'repo':
        return choice.repo.map((r) => repos.find((x) => x.id === r)?.name ?? `#${r}`).join(', ')
      case 'updated':
        if (choice.updated !== 'custom') return tr(UPDATED_KEY[choice.updated])
        return [choice.from, choice.to].filter(Boolean).join(' – ') || tr('roadmap.filters.customRange')
    }
  }
  const chips = activeFields(choice).map((field) => {
    const name = tr(FIELD_NAME[field])
    const value = valueOf(field)
    return { field, name, value, remove: tr('roadmap.filters.removeFilter', { field: name, value }) }
  })
  const removeField = (field: Field) => {
    // The focus moves before the chip goes: to the chip after it (the one before, when it is the last), or to the
    // Filter button when no chip is left. A button removed with the focus on it leaves the focus on the page.
    const at = chips.findIndex((c) => c.field === field)
    const next = chips[at + 1] ?? chips[at - 1]
    const target = next ? chipButtons.current.get(next.field) : filterButton.current
    target?.focus()
    change(
      field === 'stage'
        ? { stage: [] }
        : field === 'tag'
          ? { tag: [] }
          : field === 'who'
            ? { who: [] }
            : field === 'complexity'
              ? { complexity: [] }
              : field === 'repo'
                ? { repo: [] }
                : { updated: 'any', from: '', to: '' },
    )
  }
  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <div className="flex items-center gap-1.5">
            <h1 className="text-xl font-semibold tracking-tight">{tr('roadmap.title')}</h1>
            <LeftOut head={head} />
          </div>
          <p className="text-sm text-muted-foreground">{tr('roadmap.subtitle')}</p>
        </div>
        <ChipTabs
          chips={[
            { key: 'all', label: tr('roadmap.filter.all'), count: n(tickets.length) },
            { key: 'blocked', label: tr('roadmap.filter.blocked'), count: n(blocked.length) },
            { key: 'review', label: tr('roadmap.filter.review'), count: n(review.length) },
          ]}
          value={choice.show}
          onChange={(v: Show) => change({ show: v })}
          // A long translation wraps onto a second row instead of widening the page.
          listClassName="max-w-full max-sm:flex-wrap max-sm:group-data-horizontal/tabs:h-auto"
        />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <FilterPanel
          buttonRef={filterButton}
          choice={choice}
          q={q}
          now={now}
          rows={rows}
          stages={stageOptions}
          repos={repos}
          tags={tagOptions(rows)}
          assignees={assigneeOptions(rows)}
          anySet={filtering || choice.show !== 'all'}
          counted={Boolean(data && !error)}
          onChange={change}
          onReset={reset}
        />
        <RoadmapSearch key={searchEpoch} q={q} onSearch={search} />
      </div>
      {filtering && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          {/* Counted from the tickets, so only once they have arrived: a failed request says so below, not 0 of 0. */}
          {data && !error && (
            <span role="status" className="mr-1 text-muted-foreground tabular-nums">
              {tr('roadmap.filters.showing', { count: all.length, shown: shown.length, total: all.length })}
            </span>
          )}
          {chips.map((c) => (
            <span
              key={c.field}
              className="inline-flex max-w-full min-w-0 items-center gap-1 rounded-md border bg-muted/50 py-0.5 pr-0.5 pl-2.5 text-xs max-sm:min-h-11 max-sm:pl-3"
            >
              <span className="min-w-0 break-words">
                {c.name}: {c.value}
              </span>
              <Tip content={c.remove}>
                <Button
                  ref={(el: HTMLButtonElement | null) => {
                    if (el) chipButtons.current.set(c.field, el)
                    else chipButtons.current.delete(c.field)
                  }}
                  variant="ghost"
                  size="icon-xs"
                  className="shrink-0 max-sm:size-11"
                  aria-label={c.remove}
                  onClick={notRepeated(() => removeField(c.field))}
                >
                  <X />
                </Button>
              </Tip>
            </span>
          ))}
          <Button variant="ghost" size="sm" className="max-sm:h-11" onClick={notRepeated(reset)}>
            {tr('roadmap.filters.reset')}
          </Button>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2 text-xs text-muted-foreground">
        <div className="flex flex-wrap gap-4">
          <Stat n={n(shown.length)} label={tr('roadmap.stat.tickets', { count: shown.length })} />
          <Stat
            n={n(every.length - shown.length)}
            label={tr('roadmap.stat.lanes', { count: every.length - shown.length })}
          />
          <Stat n={n(every.filter(isBlocked).length)} label={tr('roadmap.stat.blocked')} amber />
          <Stat
            n={n(shown.filter((t) => t.stage.kind === 'review').length)}
            label={tr('roadmap.stat.inReview')}
          />
        </div>
      </div>
      <ScopeErrors head={head} />
      {/* A refetch that fails keeps the rows it had: the error is a line above them, and the rows stay. */}
      {error && data && (
        <p role="alert" className="text-sm break-words text-destructive">
          {errorMessage(error)}
        </p>
      )}
      {error && !data ? (
        <p className="text-sm break-words text-destructive">{errorMessage(error)}</p>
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
      ) : kept.length === 0 && filtering ? (
        <Empty>
          <p>{tr('roadmap.filters.noMatch')}</p>
          <Button variant="outline" size="sm" className="mt-3 max-sm:h-11" onClick={notRepeated(reset)}>
            {tr('roadmap.filters.reset')}
          </Button>
        </Empty>
      ) : shown.length === 0 ? (
        <Empty>
          {choice.show === 'all'
            ? tr('roadmap.empty.all')
            : choice.show === 'blocked'
              ? tr('roadmap.empty.blocked')
              : tr('roadmap.empty.review')}
        </Empty>
      ) : (
        <div className="overflow-hidden rounded-lg border bg-card" data-testid="roadmap">
          {shown.map((t) => (
            <RowProject key={t.row.id} value={t.projectId}>
              <TicketRows
                scopeId={id}
                projectId={String(t.projectId)}
                project={view.nameOf(t.projectId)}
                ticket={t}
                lanes={t.lanes}
              />
            </RowProject>
          ))}
        </div>
      )}
    </div>
  )
}

const UPDATED_KEY = {
  any: 'roadmap.filters.anyTime',
  '1d': 'roadmap.filters.last24h',
  '7d': 'roadmap.filters.last7d',
  '30d': 'roadmap.filters.last30d',
  custom: 'roadmap.filters.customRange',
} as const satisfies Record<Choice['updated'], string>

/** A list with the value already in it kept, once, whatever casing a tag was spelled in. */
const distinct = (xs: string[]) => {
  const seen = new Set<string>()
  return xs.filter((x) => {
    const key = x.toLowerCase()
    return !seen.has(key) && Boolean(seen.add(key))
  })
}

/** The filter button (a count of the fields set) and its panel: every field, each change applied at once. */
function FilterPanel({
  buttonRef,
  choice,
  q,
  now,
  rows,
  stages,
  repos,
  tags,
  assignees,
  anySet,
  counted,
  onChange,
  onReset,
}: {
  buttonRef: React.RefObject<HTMLButtonElement | null>
  choice: Choice
  q: string
  now: Date
  rows: FilterRow[]
  stages: StageLike[]
  repos: { id: number; name: string }[]
  tags: string[]
  assignees: string[]
  /** Whether anything is set (a field, the preset or the search): Reset is offered then. */
  anySet: boolean
  /** Whether the tickets are current: while the roadmap request fails, the counts are dashes, as the tabs' are. */
  counted: boolean
  onChange: (next: Partial<Choice>) => void
  onReset: () => void
}) {
  const { t: tr } = useTranslation()
  const words = tr('roadmap.filters.filterButton')
  const count = (field: Field) => facetCounts(rows, choice, q, now, field)
  const stageCount = count('stage')
  const tagCount = count('tag')
  const whoCount = count('who')
  const complexityCount = count('complexity')
  const repoCount = count('repo')
  const set = activeFields(choice).length
  const today = localDay(now)
  // The options stay as the last good list had them (the rows are kept); their counts are not, once a refetch fails.
  const tally = <K,>(m: Map<K, number>, key: K): number | string => (counted ? (m.get(key) ?? 0) : '–')
  const toggle = <T,>(list: T[], value: T, on: boolean) =>
    on ? [...list, value] : list.filter((x) => x !== value)
  const stageOptions = stages.map((s) => ({
    key: s.key,
    label: s.name,
    checked: choice.stage.includes(s.key),
    count: tally(stageCount, s.key),
    onChange: (on: boolean) => onChange({ stage: toggle(choice.stage, s.key, on) }),
  }))
  const repoOptions = repos.map((r) => ({
    key: String(r.id),
    label: r.name,
    checked: choice.repo.includes(r.id),
    count: tally(repoCount, String(r.id)),
    onChange: (on: boolean) => onChange({ repo: toggle(choice.repo, r.id, on) }),
  }))
  return (
    <Popover>
      <Tip content={words}>
        <PopoverTrigger
          ref={buttonRef}
          render={<Button variant="outline" size="icon" className="relative max-sm:size-11" />}
          aria-label={words}
        >
          <SlidersHorizontal />
          {set > 0 && (
            <span className="absolute -top-1 -right-1 flex min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] leading-4 font-medium text-primary-foreground tabular-nums">
              {set}
            </span>
          )}
        </PopoverTrigger>
      </Tip>
      <PopoverContent
        align="start"
        aria-label={tr('roadmap.filters.panelTitle')}
        className="w-[min(24rem,calc(100vw-2rem))] max-h-[min(36rem,var(--available-height))] gap-0 overflow-hidden p-0"
      >
        <div className="min-h-0 space-y-4 overflow-y-auto p-3">
          <FieldBlock label={tr('roadmap.filters.stage')}>
            {/* The stages of several projects can be many: past 7 options a search narrows the list. */}
            {stages.length > 7 ? (
              <ListSearch
                label={tr('roadmap.filters.stage')}
                noMatch={tr('roadmap.filters.noOptions')}
                options={stageOptions}
              />
            ) : (
              stageOptions.map(({ key, ...o }) => <Option key={key} {...o} />)
            )}
          </FieldBlock>
          <FieldBlock label={tr('roadmap.filters.tag')}>
            {/* The picked values come after the listed ones: a ticked box keeps its place under the pointer. */}
            <OrderKept names={distinct([...tags, ...choice.tag])} keyOf={(name) => name.toLowerCase()}>
              {(names) => (
                <ListSearch
                  label={tr('roadmap.filters.searchTags')}
                  noMatch={tr('roadmap.filters.noOptions')}
                  options={names.map((name) => ({
                    key: name,
                    label: name,
                    checked: choice.tag.some((x) => x.toLowerCase() === name.toLowerCase()),
                    count: tally(tagCount, name.toLowerCase()),
                    onChange: (on: boolean) =>
                      onChange({
                        tag: on
                          ? [...choice.tag, name]
                          : choice.tag.filter((x) => x.toLowerCase() !== name.toLowerCase()),
                      }),
                  }))}
                />
              )}
            </OrderKept>
          </FieldBlock>
          <FieldBlock label={tr('roadmap.filters.assignee')}>
            {/* Names are compared exactly (see matches), so "Bob" and "bob" are two options, not one. */}
            <OrderKept
              names={[...new Set([...assignees, ...choice.who.filter((w): w is string => w !== UNASSIGNED)])]}
            >
              {(names) => (
                <ListSearch
                  label={tr('roadmap.filters.searchPeople')}
                  noMatch={tr('roadmap.filters.noOptions')}
                  options={[UNASSIGNED, ...names].map((name) => ({
                    // A name is never empty, so Unassigned (no name) takes the empty key.
                    key: name ?? '',
                    label: name === UNASSIGNED ? tr('roadmap.unassigned') : name,
                    checked: choice.who.includes(name),
                    count: tally(whoCount, name),
                    onChange: (on: boolean) => onChange({ who: toggle(choice.who, name, on) }),
                  }))}
                />
              )}
            </OrderKept>
          </FieldBlock>
          <FieldBlock label={tr('roadmap.filters.complexity')}>
            {COMPLEXITIES.map((c: Complexity) => (
              <Option
                key={c}
                label={tr(`complexity.label.${c}`)}
                checked={choice.complexity.includes(c)}
                count={tally(complexityCount, c)}
                onChange={(on) => onChange({ complexity: toggle(choice.complexity, c, on) })}
              />
            ))}
          </FieldBlock>
          {repos.length >= 2 && (
            <FieldBlock label={tr('roadmap.filters.repo')}>
              {/* Past 7 options a search narrows the list, as for tags and people (the golden rule for long lists). */}
              {repos.length > 7 ? (
                <ListSearch
                  label={tr('roadmap.filters.searchRepos')}
                  noMatch={tr('roadmap.filters.noOptions')}
                  options={repoOptions}
                />
              ) : (
                repoOptions.map((o) => (
                  <Option
                    key={o.key}
                    label={o.label}
                    checked={o.checked}
                    count={o.count}
                    onChange={o.onChange}
                  />
                ))
              )}
            </FieldBlock>
          )}
          <FieldBlock label={tr('roadmap.filters.updated')}>
            <div role="radiogroup" aria-label={tr('roadmap.filters.updated')} className="space-y-0.5">
              {UPDATED.map((u) => (
                <label
                  key={u}
                  className="flex min-h-11 cursor-pointer items-center gap-2.5 rounded-sm px-1 text-sm hover:bg-muted sm:min-h-7"
                >
                  <input
                    type="radio"
                    name="roadmap-updated"
                    value={u}
                    checked={choice.updated === u}
                    onChange={() => onChange({ updated: u, ...(u === 'custom' ? {} : { from: '', to: '' }) })}
                    className="size-4 accent-primary focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                  />
                  {tr(UPDATED_KEY[u])}
                </label>
              ))}
            </div>
            {choice.updated === 'custom' && (
              <div className="flex flex-wrap gap-2 pt-1">
                <DatePicker
                  placeholder={tr('roadmap.filters.from')}
                  value={choice.from || undefined}
                  max={choice.to || today}
                  onChange={(d: string | undefined) => onChange({ from: d ?? '' })}
                />
                <DatePicker
                  placeholder={tr('roadmap.filters.to')}
                  value={choice.to || undefined}
                  min={choice.from || undefined}
                  max={today}
                  onChange={(d: string | undefined) => onChange({ to: d ?? '' })}
                />
              </div>
            )}
          </FieldBlock>
        </div>
        <div className="flex justify-end border-t p-2">
          <Button
            variant="ghost"
            size="sm"
            className="max-sm:h-11"
            disabled={!anySet}
            onClick={notRepeated(onReset)}
          >
            {tr('roadmap.filters.reset')}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}

/**
 * The names of a list in the order they had when the panel opened (see keepOrder). The panel's popup unmounts on
 * close, so each opening takes a fresh order; while it is open, a refetch that re-sorts the names does not move them.
 */
function OrderKept({
  names,
  keyOf,
  children,
}: {
  names: string[]
  keyOf?: (name: string) => string
  children: (names: string[]) => React.ReactNode
}) {
  const [order, setOrder] = useState(names)
  const kept = keepOrder(order, names, keyOf)
  if (kept.length !== order.length || kept.some((name, i) => name !== order[i])) setOrder(kept)
  return children(kept)
}

function FieldBlock({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <fieldset className="min-w-0 space-y-1">
      <legend className="mb-1 text-xs font-medium text-muted-foreground">{label}</legend>
      {children}
    </fieldset>
  )
}

/** One checkbox of a field, with the count of the rows it leaves. */
function Option({
  label,
  checked,
  count,
  onChange,
}: {
  label: string
  checked: boolean
  count: number | string
  onChange: (on: boolean) => void
}) {
  // The label names the box alone: the count sits beside it, not in the name a screen reader reads.
  const id = useId()
  return (
    <div className="flex items-center gap-2.5 rounded-sm px-1 text-sm hover:bg-muted">
      <Checkbox id={id} checked={checked} onCheckedChange={(on) => onChange(on)} />
      <label
        htmlFor={id}
        className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center break-words sm:min-h-7"
      >
        {label}
      </label>
      <span className="tabular-nums text-muted-foreground">{count}</span>
    </div>
  )
}

/**
 * A field with many values (tags, people): a search field, and the values in a list of a fixed height that
 * scrolls inside itself. The values picked stay listed, so one can be taken off whatever the search says.
 */
function ListSearch({
  label,
  noMatch,
  options,
}: {
  label: string
  noMatch: string
  options: {
    key: string
    label: string
    checked: boolean
    count: number | string
    onChange: (on: boolean) => void
  }[]
}) {
  const [query, setQuery] = useState('')
  const needle = query.trim().toLowerCase()
  const found = options.filter((o) => o.label.toLowerCase().includes(needle) || o.checked)
  return (
    <div className="space-y-1">
      <Input
        type="search"
        aria-label={label}
        placeholder={label}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        className="h-8 max-sm:h-11 [&::-webkit-search-cancel-button]:hidden"
      />
      <div className="max-h-44 overflow-y-auto pr-1">
        {found.length === 0 && <p className="px-1 py-1 text-xs text-muted-foreground">{noMatch}</p>}
        {found.map((o) => (
          <Option key={o.key} label={o.label} checked={o.checked} count={o.count} onChange={o.onChange} />
        ))}
      </div>
    </div>
  )
}

/**
 * The search over the tickets (`?q=`): what is typed reaches the URL once the typing pauses; Escape or the
 * clear button empty it at once. The search is not remembered: it is in the URL, for a link to share.
 */
function RoadmapSearch({ q, onSearch }: { q: string; onSearch: (q: string) => void }) {
  const { t } = useTranslation()
  const [text, setText] = useState(q)
  // The query this field last sent: another one in the URL came from elsewhere (a link, Back).
  const sent = useRef(q)
  const send = useRef(onSearch)
  send.current = onSearch
  const field = useRef<HTMLInputElement>(null)
  useEffect(() => {
    // The URL holds what the sent text reads as (see searchText): a JSON-shaped text is no search, so the URL has none.
    if (q === (searchText(sent.current) ?? '')) return
    sent.current = q
    setText(q)
  }, [q])
  useEffect(() => {
    const next = text.trim()
    if (next === sent.current) return
    const typing = setTimeout(() => {
      sent.current = next
      send.current(next)
    }, 200)
    return () => clearTimeout(typing)
  }, [text])
  const clear = () => {
    setText('')
    sent.current = ''
    send.current('')
    // The clear button goes with the text, so the focus goes to the box it cleared.
    field.current?.focus()
  }
  return (
    <div className="relative min-w-0 flex-1 basis-56 sm:max-w-sm">
      <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        ref={field}
        type="search"
        aria-label={t('roadmap.filters.search')}
        placeholder={t('roadmap.filters.search')}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Escape' || !text) return
          e.preventDefault()
          clear()
        }}
        className="h-8 pr-9 pl-8 max-sm:h-11 [&::-webkit-search-cancel-button]:hidden"
      />
      {text && (
        <Tip content={t('roadmap.filters.clearSearch')}>
          <button
            type="button"
            aria-label={t('roadmap.filters.clearSearch')}
            onClick={notRepeated(clear)}
            className="absolute top-1/2 right-0.5 flex size-8 -translate-y-1/2 items-center justify-center rounded text-muted-foreground hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none max-sm:size-11"
          >
            <X className="size-4" />
          </button>
        </Tip>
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
function useLanesOpen(scopeId: string, ticketId: number): [boolean, (open: boolean) => void] {
  const key = `roadmap.folded.${scopeId}`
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
  scopeId,
  projectId,
  project,
  ticket,
  lanes,
}: {
  /** The projects of the page, as its address names them. */
  scopeId: string
  projectId: string
  /** The project's name, on a page of several. */
  project: string | undefined
  ticket: RoadmapItem
  lanes: RoadmapItem[]
}) {
  const { t: tr } = useTranslation()
  const [open, setOpen] = useLanesOpen(scopeId, ticket.row.id)
  return (
    <section className="border-b last:border-b-0" aria-label={`#${ticket.row.id} ${ticket.row.title}`}>
      <Row projectId={projectId} item={ticket}>
        <RowProjectName name={project} />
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
  children,
}: {
  projectId: string
  item: RoadmapItem
  /** Set on a lane's row: how deep it sits under the ticket, and whether it is the last one. */
  lane?: { depth: number; last: boolean }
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
