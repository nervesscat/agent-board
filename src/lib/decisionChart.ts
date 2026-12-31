/**
 * A ticket's decision chart: a few boxes, top to bottom, saying what the person does and what happens then. The first
 * box is the start and the last one the end. One box may be a question: Yes goes on to the next box, No goes to a box
 * of its own and then back to the question. Everything here is plain data in and out, for the server and the page.
 */

export type ChartStep = { id: string; title: string }
export type ChartBox = ChartStep & { no?: ChartStep }

/** The most boxes a chart has, the No side counted, and the most characters a title has. */
export const MAX_BOXES = 10
export const MIN_BOXES = 2
export const MAX_TITLE = 50

/** The window's place in the ticket page's address: a link to it opens it, and a reload keeps it open. */
export const CHART_HASH = 'decision-chart'

/** What an agent did to a box since the person last looked. `was`: the title it had; absent when it was moved. */
export type ChartMark = { kind: 'new' | 'changed'; by: string; was?: string; version: number }
/** The marks by box id, and the boxes an agent took out since the person last looked. */
export type ChartMarks = {
  boxes: Record<string, ChartMark>
  removed: { title: string; by: string; version: number }[]
}
export const NO_MARKS: ChartMarks = { boxes: {}, removed: [] }

export type DraftState = 'none' | 'making' | 'ready' | 'failed'
export const DRAFT_STATES: readonly DraftState[] = ['none', 'making', 'ready', 'failed']

/** `again`: it was approved, and something of it changed since. */
export type ChartApproval = 'open' | 'approved' | 'again'

export const countBoxes = (chart: readonly ChartBox[]) => chart.reduce((n, b) => n + (b.no ? 2 : 1), 0)

/** A question is never the first or the last box: it needs a way in and a way on. */
export const fits = (chart: readonly ChartBox[]) =>
  chart.length >= MIN_BOXES && !chart[0]!.no && !chart.at(-1)!.no

const quoted = (title: string) => `"${title.length > 80 ? `${title.slice(0, 80)}…` : title}"`

/** What is wrong with a chart, said so that an agent can put it right; null when nothing is. */
export function chartProblem(chart: readonly ChartBox[]): string | null {
  const steps = chart.flatMap((b) => (b.no ? [b, b.no] : [b]))
  const blank = steps.findIndex((s) => !s.title)
  if (blank >= 0) return `box ${blank + 1} has no title: give it a few words, such as "Press the button"`
  const long = steps.filter((s) => s.title.length > MAX_TITLE)
  if (long.length)
    return `a title is at most ${MAX_TITLE} characters, and ${long
      .map((s) => `${quoted(s.title)} has ${s.title.length}`)
      .join(
        ', ',
      )}: say it more simply, in a few words such as "Press the button", with no description or detail`
  if (chart.length < MIN_BOXES)
    return `a chart has at least ${MIN_BOXES} boxes: what the person does first and what they have at the end`
  const count = countBoxes(chart)
  if (count > MAX_BOXES)
    return `a chart has at most ${MAX_BOXES} boxes, a No side counted, and this one has ${count}: say it more simply, usually in 4 to 7 boxes; leave out what the person does not see and join steps that are one to them`
  if (chart.filter((b) => b.no).length > 1)
    return 'a chart splits once at most: keep the one question where the result really differs for the person'
  if (!fits(chart))
    return 'a question cannot be the first or the last box: put a box before it and one after it, for Yes'
  if (new Set(steps.map((s) => s.id)).size !== steps.length) return 'two boxes have the same id'
  return null
}

/** The ids of `a` and `b` that kept their order between the two: the longest run of them both have in one order. */
function inOrder(a: readonly string[], b: readonly string[]): Set<string> {
  const best = Array.from({ length: a.length + 1 }, () => Array.from({ length: b.length + 1 }, () => 0))
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      best[i]![j] = a[i] === b[j] ? best[i + 1]![j + 1]! + 1 : Math.max(best[i + 1]![j]!, best[i]![j + 1]!)
  const kept = new Set<string>()
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (a[i] === b[j]) {
      kept.add(a[i]!)
      i++
      j++
    } else if (best[i + 1]![j]! >= best[i]![j + 1]!) i++
    else j++
  }
  return kept
}

const idsOf = (chart: readonly ChartBox[]) => chart.map((b) => b.id)
const sameStep = (a: ChartStep | undefined, b: ChartStep | undefined) =>
  a?.id === b?.id && a?.title === b?.title
export const sameChart = (a: readonly ChartBox[], b: readonly ChartBox[]) =>
  a.length === b.length && a.every((box, i) => sameStep(box, b[i]) && sameStep(box.no, b[i]!.no))

/** The boxes both charts have that stand in another place in the second one. */
function movedIds(from: readonly ChartBox[], to: readonly ChartBox[]): Set<string> {
  const both = new Set(idsOf(to))
  const kept = inOrder(
    idsOf(from).filter((id) => both.has(id)),
    idsOf(to),
  )
  return new Set(idsOf(from).filter((id) => both.has(id) && !kept.has(id)))
}

/** Puts `box` where `order` has it: after the nearest box before it there that `chart` has too, else first. */
function placeLike(chart: ChartBox[], box: ChartBox, order: readonly string[]) {
  for (let i = order.indexOf(box.id) - 1; i >= 0; i--) {
    const at = chart.findIndex((b) => b.id === order[i])
    if (at >= 0) return void chart.splice(at + 1, 0, box)
  }
  chart.unshift(box)
}

/**
 * Two changes made at once, both kept: what turned `base` into `mine`, done to `current`, which someone else changed
 * from the same `base`. `clash` names the boxes both touched in ways that cannot both hold (two new names for one box,
 * a new name for a box the other took out), or says why the two together are no chart: nothing is then to be saved.
 */
export function mergeCharts(
  base: readonly ChartBox[],
  mine: readonly ChartBox[],
  current: readonly ChartBox[],
): { chart: ChartBox[] } | { clash: string[] } {
  if (sameChart(base, current)) return { chart: [...mine] }
  const was = new Map(base.map((b) => [b.id, b]))
  const want = new Map(mine.map((b) => [b.id, b]))
  const clash: string[] = []
  let out = current.map((b) => ({ ...b }))
  for (const b of base) {
    if (want.has(b.id)) continue
    const now = out.find((x) => x.id === b.id)
    if (now && !(sameStep(now, b) && sameStep(now.no, b.no))) clash.push(now.title)
    out = out.filter((x) => x.id !== b.id)
  }
  for (const m of mine) {
    const b = was.get(m.id)
    if (!b) continue
    const renamed = m.title !== b.title
    const split = !sameStep(m.no, b.no)
    const now = out.find((x) => x.id === m.id)
    if (!now) {
      if (renamed || split) clash.push(m.title)
      continue
    }
    if (renamed) {
      if (now.title !== b.title && now.title !== m.title) clash.push(now.title)
      now.title = m.title
    }
    if (split) {
      if (!sameStep(now.no, b.no) && !sameStep(now.no, m.no)) clash.push(now.title)
      if (m.no) now.no = { ...m.no }
      else delete now.no
    }
  }
  const order = idsOf(mine)
  const moved = movedIds(base, mine)
  for (const id of order) {
    const at = out.findIndex((x) => x.id === id)
    if (moved.has(id) && at >= 0) placeLike(out, out.splice(at, 1)[0]!, order)
    else if (!was.has(id) && at < 0) placeLike(out, { ...want.get(id)! }, order)
    // The same new box, saved already: once is enough. Another one under its id is not to be dropped.
    else if (!was.has(id) && out[at]!.title !== want.get(id)!.title) clash.push(out[at]!.title)
  }
  if (clash.length) return { clash: [...new Set(clash)] }
  const problem = chartProblem(out)
  return problem ? { clash: [problem] } : { chart: out }
}

/** The steps of a chart by id, a No side among them. */
const stepsOf = (chart: readonly ChartBox[]) =>
  new Map(
    chart.flatMap((b): [string, ChartStep][] =>
      b.no
        ? [
            [b.id, b],
            [b.no.id, b.no],
          ]
        : [[b.id, b]],
    ),
  )

/**
 * The marks after a change from `before` to `after`. An agent's change marks what it touched; the person's own clears
 * the marks of what they touched, for they have seen it.
 */
export function marksAfter(
  marks: ChartMarks,
  before: readonly ChartBox[],
  after: readonly ChartBox[],
  change: { by: string; agent: boolean; version: number },
): ChartMarks {
  const old = stepsOf(before)
  const now = stepsOf(after)
  const moved = movedIds(before, after)
  const boxes: ChartMarks['boxes'] = {}
  for (const [id, step] of now) {
    const had = old.get(id)
    const mark = marks.boxes[id]
    // Of two boxes that changed places either may count as the moved one: a person's move clears no mark.
    if (had && had.title === step.title && !(change.agent && moved.has(id))) {
      if (mark) boxes[id] = mark
      continue
    }
    if (!change.agent) continue
    const { by, version } = change
    if (!had || mark?.kind === 'new') boxes[id] = { kind: 'new', by, version }
    else {
      const first = mark?.was ?? had.title
      // Back to the name the person knows, in its place: nothing to point at.
      if (first === step.title && !moved.has(id)) continue
      boxes[id] = { kind: 'changed', by, version, ...(first === step.title ? {} : { was: first }) }
    }
  }
  const removed = marks.removed.filter((r) => ![...now.values()].some((s) => s.title === r.title))
  if (change.agent)
    for (const [id, step] of old)
      if (!now.has(id) && marks.boxes[id]?.kind !== 'new')
        removed.push({ title: marks.boxes[id]?.was ?? step.title, by: change.by, version: change.version })
  return { boxes, removed }
}

/** The marks left once the person has looked at the chart as it was in `version`. */
export const marksSeen = (marks: ChartMarks, version: number): ChartMarks => ({
  boxes: Object.fromEntries(Object.entries(marks.boxes).filter(([, m]) => m.version > version)),
  removed: marks.removed.filter((r) => r.version > version),
})

/** A chart as the numbered lines an agent reads. */
export function chartLines(chart: readonly ChartBox[]): string {
  return chart
    .map(
      (b, i) =>
        `${i + 1}. ${b.title}${b.no ? ` No: ${b.no.title}, then back to the question. Yes: go on.` : ''}`,
    )
    .join('\n')
}

/** What differs between two charts, in words, for the agent that builds from the first one. */
export function chartDifference(from: readonly ChartBox[], to: readonly ChartBox[]): string {
  const old = stepsOf(from)
  const now = stepsOf(to)
  const moved = movedIds(from, to)
  const lines = [
    ...[...now].flatMap(([id, s]) => {
      const had = old.get(id)
      if (!had) return [`- New: ${s.title}`]
      if (had.title !== s.title) return [`- Changed: ${had.title} → ${s.title}`]
      return moved.has(id) ? [`- Moved: ${s.title}`] : []
    }),
    ...[...old].flatMap(([id, s]) => (now.has(id) ? [] : [`- Removed: ${s.title}`])),
  ]
  return lines.join('\n')
}
