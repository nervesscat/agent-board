import { shared } from '#/i18n'
import { byName } from '#/lib/byName'
import type { StageColor, StageKind } from '#/lib/constants'
import { fold, hasWords } from '#/lib/findText'

/**
 * The command palette's items: one ranked list over tickets, pages, settings and actions. The items
 * themselves are built by the palette (`#/components/CommandPalette`); this module only decides what
 * matches a query and in what order, so the ranking can be tested on its own.
 */
export const PALETTE_KINDS = ['ticket', 'page', 'setting', 'action'] as const
export type PaletteKind = (typeof PALETTE_KINDS)[number]

export const PALETTE_KIND_LABEL: Record<PaletteKind, string> = {
  // Read while rendering, in the language shown then.
  get ticket() {
    return shared.t('palette.kinds.ticket')
  },
  get page() {
    return shared.t('palette.kinds.page')
  },
  get setting() {
    return shared.t('palette.kinds.setting')
  },
  get action() {
    return shared.t('palette.kinds.action')
  },
}

/** A ticket's stage, as the badge shows it. */
export interface PaletteStage {
  name: string
  color: StageColor
  kind: StageKind
}

export interface PaletteItem {
  /** Unique and stable, so a recent can be remembered and resolved again. */
  key: string
  kind: PaletteKind
  title: string
  /** The line above the subtitle: a lane's parent, by number and title. */
  parent?: string
  /** Whose it is, when the box searches several projects. */
  project?: string
  /** What it is, in a few words: it is found by them, and they show where they tell something (`shownSubtitle`). */
  subtitle?: string
  /** Words the item is found by beyond its title. */
  keywords?: string[]
  /** A ticket's number, for `#12` and `12`. */
  ticketId?: number
  /** A ticket's stage, for its badge. */
  stage?: PaletteStage
}

export interface PaletteGroup<T extends PaletteItem = PaletteItem> {
  kind: PaletteKind
  label: string
  items: T[]
}

const ORDER = new Map(PALETTE_KINDS.map((kind, at) => [kind, at]))

/** The query as matching works on it: trimmed, lowercased, its runs of spaces as one. */
export const normalizeQuery = (query: string) => fold(query).trim().replace(/\s+/g, ' ')

/** A query that names a ticket by number, `#12` or `12`, and what is left after it. */
const TICKET_NUMBER = /^#?(\d+)(?:\s+(.+))?$/

/**
 * How well an item matches the query, or null when it does not. Higher is better.
 *
 * A ticket's exact number wins over everything else (`#12` finds #12 before a ticket whose title
 * happens to read "12"): a plain number matches a ticket's own number, then its prefix and then its
 * digits anywhere, above the text matches below. Text matches score a whole-title match first, then
 * a title starting with the query, then a word starting with it, then the query inside the title,
 * then its words in any order, and lastly, in the title alone, its letters in order with small gaps ("cmdpal", "settngs").
 */
export function scoreItem(item: PaletteItem, query: string): number | null {
  const q = normalizeQuery(query)
  if (!q) return 0
  const number = TICKET_NUMBER.exec(q)
  if (number && item.ticketId !== undefined) {
    const digits = number[1]!
    if (Number(digits) === item.ticketId) {
      if (!number[2]) return 10_000
      const rest = textScore(item, number[2])
      return rest === null ? null : 10_000 + rest
    }
    const id = String(item.ticketId)
    if (id.startsWith(digits)) return 8_000 - Math.min(id.length - digits.length, 100)
    if (id.includes(digits)) return 7_000 - Math.min(id.indexOf(digits), 100)
  }
  return textScore(item, q)
}

/** The best text score over the item's title, subtitle, keywords and its own `#number`. */
function textScore(item: PaletteItem, q: string): number | null {
  // A leading hash is how a ticket is written (`#12`), not something a title or keyword has.
  const bare = q.replace(/^#/, '')
  let best: number | null = null
  const take = (score: number | null, weight = 1) => {
    if (score === null) return
    const weighted = Math.round(score * weight)
    if (best === null || weighted > best) best = weighted
  }
  // A title match beats the same word in a subtitle or a keyword: "stages" opens the Stages section
  // before a page that only lists it among the words it is found by.
  if (item.title) take(oneText(item.title, bare) ?? fuzzy(item.title, bare))
  if (item.subtitle) take(oneText(item.subtitle, bare), 0.92)
  for (const keyword of item.keywords ?? []) take(oneText(keyword, bare), 0.85)
  if (item.ticketId !== undefined) take(oneText(`#${item.ticketId}`, bare))
  // Its words here and there, as every search field finds a ticket: below any whole hit, above a guess by letters.
  if (best === null || best < 500) {
    const words = [item.title, item.subtitle ?? '', ...(item.keywords ?? [])]
    if (bare.includes(' ') && hasWords(bare, ...words)) best = 500
  }
  return best
}

/** One text against the query: exact, prefix, word start, then inside. */
function oneText(text: string, q: string): number | null {
  if (!q) return 0
  const t = fold(text)
  if (t === q) return 1_000 - 0
  if (t.startsWith(q)) return 900 - Math.min(t.length - q.length, 100)
  const at = t.indexOf(q)
  if (at > 0) {
    const wordStart = /[\s/._:()-]/.test(t[at - 1]!)
    return (wordStart ? 800 : 700) - Math.min(at, 100)
  }
  return null
}

/**
 * What of an item's subtitle its row shows. A ticket's assignee and tags show when the query found them; a page, a
 * setting or an action says what it is only where another row has the same name (the two Daily pages).
 */
export function shownSubtitle(
  item: PaletteItem,
  query: string,
  items: readonly PaletteItem[],
): string | undefined {
  if (!item.subtitle) return undefined
  if (item.kind !== 'ticket')
    return items.some((other) => other.key !== item.key && other.title === item.title)
      ? item.subtitle
      : undefined
  const words = normalizeQuery(query)
    .split(' ')
    .filter((word) => word.length > 1)
  const found = item.subtitle.split(' · ').filter((part) => words.some((word) => fold(part).includes(word)))
  return found.join(' · ') || undefined
}

/**
 * The query's letters in a title in order, with gaps: a word typed short or with a slip. Never more than two
 * letters skipped for each typed: a short word is somewhere in most sentences letter by letter ("tax" in "Switch
 * to Sandbox"), and would find what has nothing to do with it.
 */
function fuzzy(title: string, q: string): number | null {
  const gaps = subsequenceGaps(fold(title), q)
  return gaps === null || gaps > 2 * q.length ? null : 400 - gaps
}

/**
 * The gaps a fuzzy subsequence of `q` in `t` leaves (0 for adjacent letters), or null when `q` is
 * not a subsequence of `t`.
 */
function subsequenceGaps(t: string, q: string): number | null {
  let qi = 0
  let last = -1
  let gaps = 0
  for (let ti = 0; ti < t.length && qi < q.length; ti++) {
    if (t[ti] !== q[qi]) continue
    if (last >= 0) gaps += ti - last - 1
    last = ti
    qi++
  }
  return qi === q.length ? gaps : null
}

/**
 * The items a query matches, in one ranked list: best match first, the kind only breaking a tie (so
 * a settings section that matches best comes before a page that only mentions the word). An empty
 * query keeps every item, grouped by kind. Generic so a caller's items keep what only it knows (how
 * to run one).
 */
export function rankItems<T extends PaletteItem>(items: readonly T[], query: string): T[] {
  const q = normalizeQuery(query)
  if (!q) return sortGrouped(items)
  const scored: { item: T; score: number }[] = []
  for (const item of items) {
    const score = scoreItem(item, q)
    if (score !== null) scored.push({ item, score })
  }
  scored.sort(
    (a, b) =>
      b.score - a.score ||
      ORDER.get(a.item.kind)! - ORDER.get(b.item.kind)! ||
      byName(a.item.title, b.item.title),
  )
  return scored.map((s) => s.item)
}

function sortGrouped<T extends PaletteItem>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => ORDER.get(a.kind)! - ORDER.get(b.kind)! || byName(a.title, b.title))
}

/**
 * The ranked items as the groups the palette draws, empty ones left out: in the order their best item
 * appears in `items`, which is kind order for an empty query and the best match's order otherwise.
 */
export function groupItems<T extends PaletteItem>(items: readonly T[]): PaletteGroup<T>[] {
  const groups = new Map<PaletteKind, T[]>()
  for (const item of items) {
    const group = groups.get(item.kind)
    if (group) group.push(item)
    else groups.set(item.kind, [item])
  }
  return [...groups.entries()].map(([kind, inKind]) => ({
    kind,
    label: PALETTE_KIND_LABEL[kind],
    items: inKind,
  }))
}
