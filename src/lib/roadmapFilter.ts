import { byName } from '#/lib/byName'

import { z } from 'zod'

import { COMPLEXITIES, type Complexity } from './constants'
import { hasWords } from './findText'

/**
 * The Roadmap's filter, pure: what it keeps of its tickets and lanes. Fields combine with AND, the values
 * within one field with OR. A ticket is shown when it or one of its lanes matches; when the ticket itself
 * matches, all its lanes show, when only a lane does, the ticket shows with its matching lanes only.
 */

export const SHOWS = ['all', 'blocked', 'review'] as const
/** The preset the chips pick: every ticket, those with something blocked, or those in review. */
export type Show = (typeof SHOWS)[number]

export const UPDATED = ['any', '1d', '7d', '30d', 'custom'] as const
export type Updated = (typeof UPDATED)[number]

/**
 * The assignee value of a row nobody holds. It is null, not a string, so no assignee name can be it: a name
 * that reads "-" is a name. In the URL and in storage it is written as the token "-" (a name "-" as "%2D").
 */
export const UNASSIGNED = null

export const FIELDS = ['stage', 'tag', 'who', 'complexity', 'repo', 'updated'] as const
export type Field = (typeof FIELDS)[number]

/** What the fields keep. Lists are empty for no filter; `updated` is `any` for no filter. */
export type Filter = {
  /** Stage keys. */
  stage: string[]
  /** Tags, in any casing. */
  tag: string[]
  /** Assignee names; UNASSIGNED for a row nobody holds. */
  who: (string | typeof UNASSIGNED)[]
  complexity: Complexity[]
  /** Repo ids. */
  repo: number[]
  updated: Updated
  /** The custom range's first and last local day, `YYYY-MM-DD`; either may be empty (open). */
  from: string
  to: string
}

/** What the URL carries and this browser remembers: the fields and the preset (not the search). */
export type Choice = Filter & { show: Show }

export const NO_FILTER: Filter = {
  stage: [],
  tag: [],
  who: [],
  complexity: [],
  repo: [],
  updated: 'any',
  from: '',
  to: '',
}
export const NO_CHOICE: Choice = { ...NO_FILTER, show: 'all' }

/** The URL's params of the Roadmap (lists as comma-separated text, `q` the search). */
export type UrlParams = {
  show?: Show
  stage?: string
  tag?: string
  who?: string
  complexity?: string
  repo?: string
  updated?: Updated
  from?: string
  to?: string
  q?: string
}

/** The params that name a choice: a visit with none of them takes the remembered one. */
const CHOICE_PARAMS = ['show', 'stage', 'tag', 'who', 'complexity', 'repo', 'updated', 'from', 'to'] as const

/** A row the filter reads: a ticket, or a lane. */
export type FilterRow = {
  id: number
  title: string
  assignee: string
  status: string
  tags: string[]
  complexity: Complexity
  repoId: number | null
  updatedAt: string
}

const DAY = /^\d{4}-\d{2}-\d{2}$/
const DAY_MS = 86_400_000
const WINDOW_MS = { '1d': DAY_MS, '7d': 7 * DAY_MS, '30d': 30 * DAY_MS } as const

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
const unique = <T>(xs: T[]) => [...new Set(xs)]

/** A local day as `YYYY-MM-DD`: the day a row was updated on, in the browser's time zone. */
export function localDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/**
 * A choice made of loose values (from the URL or from storage): unknown complexities, repos that are not
 * positive integers and dates that are not days are dropped, and repeats are kept once.
 */
function clean(c: {
  show: Show
  stage: string[]
  tag: string[]
  who: (string | typeof UNASSIGNED)[]
  complexity: string[]
  repo: (number | string)[]
  updated: Updated
  from: string
  to: string
}): Choice {
  const repo = c.repo.map(Number).filter((n) => Number.isInteger(n) && n > 0)
  const complexity = c.complexity.filter((x): x is Complexity =>
    (COMPLEXITIES as readonly string[]).includes(x),
  )
  const day = (x: string) => (DAY.test(x) ? x : '')
  return {
    show: c.show,
    stage: unique(c.stage),
    tag: unique(c.tag),
    who: unique(c.who),
    complexity: unique(complexity),
    repo: unique(repo),
    updated: c.updated,
    from: c.updated === 'custom' ? day(c.from) : '',
    to: c.updated === 'custom' ? day(c.to) : '',
  }
}

/**
 * A value in a comma-separated param, written so it reads back as itself: a comma or a percent sign anywhere in
 * it, whitespace at either end (the list is trimmed on read), and a bracket at the start (a list whose whole text
 * is one JSON array or object reads as one item, see `items`) is percent-encoded (%2C, %25, %20, %5B ...); a whole
 * value of "-" (which is the Unassigned token in the assignees) is %2D, so every value has one spelling.
 */
const escapeItem = (x: string) =>
  x === '-' ? '%2D' : x.replace(/[%,]|^\s|\s$|^[[{]/g, (c) => encodeURIComponent(c))
/** Reads a written value back. A text that is not a valid percent escape (typed by hand) is read as it is. */
const unescapeItem = (x: string) => {
  try {
    return decodeURIComponent(x)
  } catch {
    return x
  }
}

/** The Unassigned token of the assignees param: a bare "-", which no escaped name can be. */
const UNASSIGNED_TOKEN = '-'

const tokens = (raw: string | undefined) =>
  (raw ?? '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean)

/**
 * Whether a whole value is one JSON array or object: text that starts with [ or { and parses as JSON as a whole.
 * Such a value is one item, so a hand-typed tag such as [1,2] is not split on its comma; any other text is split.
 */
const isWholeJson = (raw: string) => {
  const t = raw.trim()
  if (!/^[[{]/.test(t)) return false
  try {
    JSON.parse(t)
    return true
  } catch {
    return false
  }
}

/** The items of a list param: its comma-separated tokens, or the whole value when it is one JSON array or object. */
const items = (raw: string | undefined): string[] => {
  if (raw !== undefined && isWholeJson(raw)) return [raw.trim()]
  return tokens(raw)
}

const list = (raw: string | undefined) => items(raw).map(unescapeItem)

/** A list param's items as the Roadmap reads them (a whole JSON array or object is one item); the lane page reads its tags so too. */
export const listItems = (raw: string | undefined): string[] => items(raw)

/** The assignees of the param: the bare "-" is Unassigned, every other item a name. */
const whoList = (raw: string | undefined): (string | typeof UNASSIGNED)[] =>
  items(raw).map((t) => (t === UNASSIGNED_TOKEN ? UNASSIGNED : unescapeItem(t)))

/** The choice the URL names: a missing param is the default. */
/**
 * The search a text reads as. A text no list can read (a JSON object, array, boolean or null, as the address reads it)
 * is no search, as the features page reads it: the list stays whole. Any other text is searched as typed, numbers
 * included. The search box and the address both read the search this way, so they agree.
 */
export function searchText(q: string | undefined): string | undefined {
  if (q === undefined) return undefined
  try {
    const value: unknown = JSON.parse(q)
    if (value === null || typeof value === 'boolean' || typeof value === 'object') return undefined
  } catch {}
  return q
}

export function choiceOf(p: UrlParams): Choice {
  return clean({
    show: p.show ?? 'all',
    stage: list(p.stage),
    tag: list(p.tag),
    who: whoList(p.who),
    complexity: list(p.complexity),
    repo: list(p.repo),
    updated: p.updated ?? 'any',
    from: p.from ?? '',
    to: p.to ?? '',
  })
}

/** The URL's params for a choice (and the search): an unset value has no param, so the URL stays short. */
export function paramsOf(c: Choice, q?: string): UrlParams {
  const join = (xs: (string | number)[]) =>
    xs.length ? xs.map((x) => escapeItem(String(x))).join(',') : undefined
  return {
    show: c.show === 'all' ? undefined : c.show,
    stage: join(c.stage),
    tag: join(c.tag),
    who: c.who.length
      ? c.who.map((w) => (w === UNASSIGNED ? UNASSIGNED_TOKEN : escapeItem(w))).join(',')
      : undefined,
    complexity: join(c.complexity),
    repo: join(c.repo),
    updated: c.updated === 'any' ? undefined : c.updated,
    from: c.updated === 'custom' ? c.from || undefined : undefined,
    to: c.updated === 'custom' ? c.to || undefined : undefined,
    q: q || undefined,
  }
}

export function hasChoiceParams(p: UrlParams): boolean {
  return CHOICE_PARAMS.some((k) => p[k] !== undefined)
}

const SAVED = z.object({
  show: z.enum(SHOWS).catch('all'),
  stage: z.array(z.string()).catch([]),
  tag: z.array(z.string()).catch([]),
  who: z.array(z.string().nullable()).catch([]),
  complexity: z.array(z.string()).catch([]),
  repo: z.array(z.number()).catch([]),
  updated: z.enum(UPDATED).catch('any'),
  from: z.string().catch(''),
  to: z.string().catch(''),
})

/** The choice this browser stored, if it holds one that is not the default. */
export function savedChoice(raw: unknown): Choice | undefined {
  const parsed = SAVED.safeParse(raw)
  if (!parsed.success) return undefined
  const c = clean(parsed.data)
  return isDefault(c) ? undefined : c
}

/**
 * The choice with the stages and repos the project does not have dropped. A stage or repo deleted after the
 * address or the stored choice named it would otherwise hide every row, with no chip to say why.
 */
export function knownChoice(c: Choice, known: { stages: string[]; repos: number[] }): Choice {
  return {
    ...c,
    stage: c.stage.filter((key) => known.stages.includes(key)),
    repo: c.repo.filter((id) => known.repos.includes(id)),
  }
}

/** Whether a choice is the plain Roadmap: no field set and the preset on All. */
export const isDefault = (c: Choice) => c.show === 'all' && !isFiltering(c)

/** Whether a field is set (the search is not one of them). */
export function isFiltering(f: Filter): boolean {
  return activeFields(f).length > 0
}

/** The fields set, in the order the panel lists them. */
export function activeFields(f: Filter): Field[] {
  const on: Field[] = []
  if (f.stage.length) on.push('stage')
  if (f.tag.length) on.push('tag')
  if (f.who.length) on.push('who')
  if (f.complexity.length) on.push('complexity')
  if (f.repo.length) on.push('repo')
  if (f.updated !== 'any') on.push('updated')
  return on
}

/** The search as the row reads it: an id (`#12` or `12`), or words of the title, the assignee or a tag. */
function searched(row: FilterRow, q: string): boolean {
  const s = q.trim().toLowerCase()
  if (!s) return true
  const id = /^#?(\d+)$/.exec(s)
  if (id && row.id === Number(id[1])) return true
  return hasWords(s, row.title, row.assignee, ...row.tags)
}

function updatedMatches(at: string, f: Filter, now: Date): boolean {
  if (f.updated === 'any') return true
  const t = Date.parse(at)
  if (f.updated === 'custom') {
    const day = localDay(new Date(t))
    return (!f.from || day >= f.from) && (!f.to || day <= f.to)
  }
  return now.getTime() - t <= WINDOW_MS[f.updated]
}

/**
 * Whether one row (a ticket or a lane) passes the fields and the search. `except` leaves one field out,
 * for the counts the field's own options show.
 */
export function matches(row: FilterRow, f: Filter, q: string, now: Date, except?: Field): boolean {
  const on = (field: Field) => field !== except
  if (on('stage') && f.stage.length && !f.stage.includes(row.status)) return false
  if (on('tag') && f.tag.length && !row.tags.some((t) => f.tag.some((x) => same(x, t)))) return false
  if (on('who') && f.who.length && !f.who.includes(row.assignee || UNASSIGNED)) return false
  if (on('complexity') && f.complexity.length && !f.complexity.includes(row.complexity)) return false
  if (on('repo') && f.repo.length && (row.repoId === null || !f.repo.includes(row.repoId))) return false
  if (on('updated') && !updatedMatches(row.updatedAt, f, now)) return false
  return searched(row, q)
}

/** A ticket as the filter reads it: its own row and its lanes' rows. */
export type WithLanes = FilterRow & { lanes: FilterRow[] }

/**
 * The tickets the fields and the search leave, each with the lanes it shows: all of them when the ticket
 * matches, else the matching ones; a ticket with no match of its own or in its lanes is left out.
 */
export function filterTree<T extends WithLanes>(
  tickets: T[],
  f: Filter,
  q: string,
  now: Date,
): { ticket: T; lanes: T['lanes'] }[] {
  const out: { ticket: T; lanes: T['lanes'] }[] = []
  for (const ticket of tickets) {
    const own = matches(ticket, f, q, now)
    const lanes = ticket.lanes.filter((l) => own || matches(l, f, q, now)) as T['lanes']
    if (own || lanes.length) out.push({ ticket, lanes })
  }
  return out
}

/** The keys of a row under one field: its stage, each of its tags (lower case), its assignee, and so on. */
function keysOf(row: FilterRow, field: Field): (string | typeof UNASSIGNED)[] {
  switch (field) {
    case 'stage':
      return [row.status]
    case 'tag':
      return unique(row.tags.map((t) => t.toLowerCase()))
    case 'who':
      return [row.assignee || UNASSIGNED]
    case 'complexity':
      return [row.complexity]
    case 'repo':
      return row.repoId === null ? [] : [String(row.repoId)]
    case 'updated':
      return []
  }
}

/**
 * How many tickets picking each option of a field leaves (filterTree), as the tabs and the line over the list count
 * them: a ticket counts once, for itself or for its lanes. The keys are `keysOf`'s (tags in lower case).
 */
export function facetCounts(
  tickets: WithLanes[],
  f: Filter,
  q: string,
  now: Date,
  field: Field,
): Map<string | typeof UNASSIGNED, number> {
  const counts = new Map<string | typeof UNASSIGNED, number>()
  for (const ticket of tickets) {
    const left = [ticket, ...ticket.lanes].filter((row) => matches(row, f, q, now, field))
    for (const key of unique(left.flatMap((row) => keysOf(row, field))))
      counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return counts
}

/** The distinct tags of the rows, the most used first (then by name), each in the casing it first has. */
export function tagOptions(rows: FilterRow[]): string[] {
  const seen = new Map<string, { name: string; count: number }>()
  for (const row of rows)
    for (const tag of unique(row.tags)) {
      const key = tag.toLowerCase()
      const hit = seen.get(key)
      if (hit) hit.count++
      else seen.set(key, { name: tag, count: 1 })
    }
  return [...seen.values()].sort((a, b) => b.count - a.count || byName(a.name, b.name)).map((x) => x.name)
}

/**
 * The order a list keeps while the panel is open: the names it had, those no longer listed dropped, and a name
 * new since then at the end (in the order given). The lists re-sort on each refetch, so a list reads this order
 * instead, and a box does not move under the pointer between the two clicks of a double click. `keyOf` says which
 * names are the same entry (a tag is the same in any casing): a kept entry takes the name it is listed under now.
 */
export function keepOrder(
  order: string[],
  names: string[],
  keyOf: (name: string) => string = (name) => name,
): string[] {
  const listed = new Map(names.map((name) => [keyOf(name), name]))
  const had = new Set<string>()
  const kept: string[] = []
  for (const name of order) {
    const key = keyOf(name)
    const now = listed.get(key)
    if (now !== undefined && !had.has(key)) {
      had.add(key)
      kept.push(now)
    }
  }
  return [...kept, ...names.filter((name) => !had.has(keyOf(name)))]
}

/** The distinct assignees of the rows, by name (nobody is not one of them: see UNASSIGNED). */
export function assigneeOptions(rows: FilterRow[]): string[] {
  return unique(rows.map((r) => r.assignee).filter(Boolean)).sort(byName)
}
