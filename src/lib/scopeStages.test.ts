import { describe, expect, it } from 'vitest'

import type { StageKind } from './constants'
import {
  columnOf,
  mergeStages,
  mergedColumn,
  placeInMerged,
  stageIn,
  withMergedPlacement,
} from './scopeStages'

const stage = (key: string, name: string, kind: StageKind) => ({ key, name, kind, color: 'gray' as const })
const one = {
  id: 1,
  stages: [
    stage('backlog', 'Backlog', 'open'),
    stage('todo', 'To do', 'open'),
    stage('doing', 'In progress', 'active'),
    stage('done', 'Done', 'done'),
  ],
}
const two = {
  id: 2,
  stages: [
    stage('first', 'backlog', 'open'),
    stage('triage', 'Triage', 'open'),
    stage('next', 'TO DO', 'open'),
    stage('check', 'In progress', 'review'),
    stage('released', 'Released', 'done'),
    stage('over', 'Done', 'done'),
  ],
}

describe('mergeStages', () => {
  const columns = mergeStages([one, two])

  it('makes one column of the stages with one name and one kind, and keeps the rest apart', () => {
    expect(columns.map((c) => [c.kind, c.name])).toEqual([
      ['open', 'Backlog'],
      ['open', 'Triage'],
      ['open', 'To do'],
      ['active', 'In progress'],
      ['review', 'In progress'],
      ['done', 'Released'],
      ['done', 'Done'],
    ])
    expect(new Set(columns.map((c) => c.key)).size).toBe(columns.length)
  })

  it('gives a card the stage of its own project, and none where that has none', () => {
    const todo = columns.find((c) => c.name === 'To do')!
    expect(stageIn(todo, 1)).toBe('todo')
    expect(stageIn(todo, 2)).toBe('next')
    expect(stageIn(columns.find((c) => c.name === 'Triage')!, 1)).toBeUndefined()
  })

  it('finds a card by its project as well as its stage', () => {
    expect(columnOf(columns, { projectId: 2, status: 'first' })?.name).toBe('Backlog')
    expect(columnOf(columns, { projectId: 1, status: 'first' })).toBeUndefined()
  })

  it('of one project is its own columns', () => {
    expect(mergeStages([one]).map((c) => c.name)).toEqual(one.stages.map((s) => s.name))
    expect(mergeStages([])).toEqual([])
  })
})

describe('a merged column', () => {
  const [backlog] = mergeStages([one, two])
  const card = (id: number, projectId: number, rank: number | null, updatedAt = '2026-01-01') => ({
    id,
    projectId,
    status: projectId === 1 ? 'backlog' : 'first',
    rank,
    updatedAt,
  })
  const items = [
    card(10, 1, null, '2026-01-02'),
    card(11, 1, 1),
    card(12, 1, 2),
    card(20, 2, 1),
    card(21, 2, 2),
    card(22, 2, null, '2026-01-03'),
  ]
  const order = (rows: typeof items) => mergedColumn(rows, backlog!).map((t) => t.id)

  it('shows the placed tickets first, whatever order the rows came in', () => {
    expect(order(items)).toEqual([11, 20, 12, 21, 22, 10])
    expect(order([...items].reverse())).toEqual([11, 20, 12, 21, 22, 10])
  })

  it('places a card among the tickets of its own project', () => {
    // Below 21 of the other project: after 11 and 12 of its own.
    expect(placeInMerged(items, backlog!, 10, 21, 'below')).toEqual({
      position: 3,
      beside: { ticketId: 12, side: 'below' },
    })
    expect(placeInMerged(items, backlog!, 12, 11, 'above')).toEqual({
      position: 1,
      beside: { ticketId: 11, side: 'above' },
    })
    expect(placeInMerged(items, backlog!, 10, 99, 'above')).toBeNull()
  })

  it('has no place to set where the column would show the same order', () => {
    // Alone of its project, already first; and past a card of the other project only.
    expect(placeInMerged([card(10, 1, 1), card(20, 2, 1)], backlog!, 10, 20, 'above')).toBeNull()
    expect(placeInMerged(items, backlog!, 12, 20, 'above')).toBeNull()
  })

  it('places a card alone of its project before the ones nobody placed', () => {
    const two = [card(10, 1, null, '2026-01-01'), card(20, 2, null, '2026-01-02')]
    expect(order(two)).toEqual([20, 10])
    expect(placeInMerged(two, backlog!, 10, 20, 'above')).toEqual({ position: 1, beside: null })
    expect(order(withMergedPlacement(two, 10, 1))).toEqual([10, 20])
  })

  it('ranks no ticket of another project', () => {
    const after = withMergedPlacement(items, 12, 1)
    expect(after.filter((t) => t.projectId === 2)).toEqual(items.filter((t) => t.projectId === 2))
    expect(order(after)).toEqual([12, 20, 11, 21, 22, 10])
  })
})
