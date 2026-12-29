import { STAGE_KINDS } from './constants'
import { type Beside, type StageLike, columnOrder, withPlacement } from './stages'

/**
 * A board of several projects. Their stages differ, so its columns are merged: the stages with one name
 * (in any casing) and one kind are one column, and any other stage is a column of its own.
 */
export interface MergedColumn extends StageLike {
  /** Names the column among the merged ones; no project's stage key. The same for the same name and kind. */
  key: string
  /** The stages it stands for, project by project in the order given. */
  stages: { projectId: number; key: string }[]
}

/** A project and its stages in board order. */
export interface StagesOf {
  id: number
  stages: readonly StageLike[]
}

const columnKey = (s: Pick<StageLike, 'name' | 'kind'>) => `${s.kind}:${s.name.trim().toLowerCase()}`

/**
 * The columns of these projects' board: by kind in the board's usual order, then in the order the projects
 * have them. A stage only a later project has goes next to the stage it follows there (else before the one
 * it precedes), so each project's own order holds as far as the projects agree. The name and colour are
 * the first project's.
 */
export function mergeStages(projects: readonly StagesOf[]): MergedColumn[] {
  return STAGE_KINDS.flatMap((kind) => {
    const columns: MergedColumn[] = []
    for (const project of projects) {
      const own = project.stages.filter((s) => s.kind === kind)
      own.forEach((s, i) => {
        const key = columnKey(s)
        const at = (stage: StageLike | undefined) =>
          stage ? columns.findIndex((c) => c.key === columnKey(stage)) : -1
        let column = columns[at(s)]
        if (!column) {
          column = { key, name: s.name, kind: s.kind, color: s.color, stages: [] }
          const after = at(own[i - 1])
          const before = own
            .slice(i + 1)
            .map(at)
            .find((n) => n >= 0)
          columns.splice(after >= 0 ? after + 1 : (before ?? columns.length), 0, column)
        }
        column.stages.push({ projectId: project.id, key: s.key })
      })
    }
    return columns
  })
}

/** The stage a card of the project gets when it is dropped on the column; undefined: it has none there. */
export const stageIn = (column: MergedColumn, projectId: number): string | undefined =>
  column.stages.find((s) => s.projectId === projectId)?.key

type ScopedCard = {
  id: number
  projectId: number
  status: string
  updatedAt: string
  rank?: number | null
}

const holds = (column: MergedColumn, t: Pick<ScopedCard, 'projectId' | 'status'>) =>
  column.stages.some((s) => s.projectId === t.projectId && s.key === t.status)

/** The column a ticket is in; undefined when its stage is none of the columns'. */
export const columnOf = <T extends MergedColumn>(
  columns: readonly T[],
  t: Pick<ScopedCard, 'projectId' | 'status'>,
): T | undefined => columns.find((c) => holds(c, t))

/**
 * The tickets of one merged column in the order it shows them: `columnOrder`, a tie between two projects
 * going to the lower project id. Each project's own tickets keep the order they have on its own board.
 */
export const mergedColumn = <T extends ScopedCard>(items: readonly T[], column: MergedColumn): T[] =>
  items.filter((t) => holds(column, t)).sort((a, b) => columnOrder(a, b) || a.projectId - b.projectId)

/**
 * What a drop within a merged column asks the server for: the place among the tickets of the card's own
 * project and stage (1-based, the card itself not counted), and the card of its own it is then next to.
 * `items` are every ticket of the board, `anchor` the card it was dropped above or below, whichever
 * project's. `beside` is null when the card is the only one of its project there.
 * Null when the card or the anchor is not in the column, or the column would show the same order after it.
 */
export function placeInMerged<T extends ScopedCard>(
  items: readonly T[],
  column: MergedColumn,
  id: number,
  anchor: number,
  side: Beside['side'],
): { position: number; beside: Beside | null } | null {
  const shown = mergedColumn(items, column)
  const self = shown.find((t) => t.id === id)
  const rest = shown.filter((t) => t.id !== id)
  const at = rest.findIndex((t) => t.id === anchor)
  if (!self || at < 0) return null
  const own = (t: T) => t.projectId === self.projectId && t.status === self.status
  const cut = side === 'above' ? at : at + 1
  const above = rest.slice(0, cut).filter(own)
  const below = rest.slice(cut).find(own)
  const last = above.at(-1)
  const position = above.length + 1
  const after = mergedColumn(withMergedPlacement([...items], id, position), column)
  if (after.every((t, i) => t.id === shown[i]!.id)) return null
  return {
    position,
    beside: last
      ? { ticketId: last.id, side: 'below' }
      : below
        ? { ticketId: below.id, side: 'above' }
        : null,
  }
}

/** `withPlacement` among the tickets of the card's own project: another project's keep their places. */
export function withMergedPlacement<T extends ScopedCard>(items: T[], id: number, position: number): T[] {
  const self = items.find((t) => t.id === id)
  if (!self) return items
  const own = items.filter((t) => t.projectId === self.projectId)
  const placed = new Map(withPlacement(own, id, position).map((t) => [t.id, t]))
  return items.map((t) => placed.get(t.id) ?? t)
}
