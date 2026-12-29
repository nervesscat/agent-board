import { asc } from 'drizzle-orm'

import { db, schema } from '#/db'
import { type Complexity, type StageKind } from '#/lib/constants'
import { ROADMAP_KINDS, type StepTask } from '#/lib/roadmap'
import type { WorkTimeline } from '#/lib/workTimeline'
import { laneTree, listTicketsOf } from './features'
import { getProject } from './projects'
import { listRepos } from './repos'
import { byProject, type Combined, idsIn, type Picked } from './scope'
import { kindOf, stagesOfProjects } from './stages'
import { timelinesFor, timelinesInSlices } from './workTimeline'

/** The kinds of stage a top-level ticket is in to show on the roadmap: being worked or waiting. */
const SHOWN = new Set(ROADMAP_KINDS)

/** One row on the roadmap: a ticket or a lane, with its tasks in tree order. */
export type RoadmapRow = {
  id: number
  projectId: number
  title: string
  assignee: string
  status: string
  /** The kind of the row's stage (blocked, review ...), so the page classifies a row without the project's stages. */
  stageKind: StageKind
  branch: string
  updatedAt: string
  /** The labels the ticket carries, as the ticket spells them. */
  tags: string[]
  complexity: Complexity
  /** The repo the ticket's branch lives in: its own, else the project's first (null when it has none). */
  repoId: number | null
  tasks: StepTask[]
  /** Its work timeline: the agents' spans, waits and hand-offs, the board's marks, totals and stalled. */
  work: WorkTimeline
}

/** A top-level ticket with its lanes (theirs too, nearest first, each with its depth under it). */
export type RoadmapTicket = RoadmapRow & { lanes: (RoadmapRow & { depth: number })[] }

/**
 * The project's roadmap: every top-level ticket in an active, blocked or review stage (archived and
 * PR tickets left out), last updated first, each with its tasks and work timeline, and its lanes' that are
 * not cancelled.
 * Read-only, one pass over the project.
 */
export function roadmap(projectId: number): RoadmapTicket[] {
  getProject(projectId)
  const { tickets, rows } = roadmapOf([projectId])
  return rows(timelinesFor(tickets, new Date()))
}

/** The roadmap of several projects as one, last updated first, read once for all of them. */
export async function combinedRoadmap({ projects, leftOut }: Picked): Promise<Combined<RoadmapTicket>> {
  const { tickets, rows } = roadmapOf(projects.map((p) => p.id))
  return { items: rows(await timelinesInSlices(tickets)), projects, leftOut, errors: [] }
}

type ListedTicket = ReturnType<typeof listTicketsOf>[number]

/** The tickets and lanes on the roadmap of these projects, and its rows once their work timelines are read. */
function roadmapOf(projectIds: number[]) {
  const stagesOf = stagesOfProjects(projectIds)
  const kind = (t: ListedTicket) => kindOf(stagesOf.get(t.projectId)!, t.status)
  const listed = listTicketsOf(projectIds)
  const ofProject = byProject(listed)
  // Last updated first: the list gives each column's placed tickets first, which the roadmap ignores.
  const roots = listed
    .filter((t) => t.parentId === null && SHOWN.has(kind(t)))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  const byId = new Map(listed.map((x) => [x.id, x]))
  const repos = byProject(listRepos())
  const lanesOf = new Map(
    roots.map((t) => {
      const depth = (id: number) => {
        let d = 0
        for (let p = byId.get(id)?.parentId; p && p !== t.id; p = byId.get(p)?.parentId) d++
        return d
      }
      const lanes = laneTree(ofProject(t.projectId), t.id)
        .filter((l) => kind(l) !== 'cancelled')
        .map((l) => ({ lane: l, depth: depth(l.id) }))
      return [t.id, lanes] as const
    }),
  )
  const tickets = [...roots, ...[...lanesOf.values()].flat().map((l) => l.lane)]
  const tasks = new Map<number, schema.Task[]>()
  if (tickets.length)
    for (const task of db
      .select()
      .from(schema.tasks)
      .where(
        idsIn(
          schema.tasks.ticketId,
          tickets.map((t) => t.id),
        ),
      )
      .orderBy(asc(schema.tasks.position), asc(schema.tasks.id))
      .all())
      tasks.set(task.ticketId, [...(tasks.get(task.ticketId) ?? []), task])
  const tasksOf = (ticketId: number): StepTask[] => {
    const own = tasks.get(ticketId) ?? []
    return own
      .filter((r) => !r.parentId)
      .flatMap((r) => [r, ...own.filter((sub) => sub.parentId === r.id)])
      .map(({ id, parentId, text, done, blocked, blockedReason }) => ({
        id,
        parentId,
        text,
        done,
        blocked,
        blockedReason,
      }))
  }
  const rows = (timelines: ReturnType<typeof timelinesFor>): RoadmapTicket[] => {
    const row = (t: ListedTicket): RoadmapRow => ({
      id: t.id,
      projectId: t.projectId,
      title: t.title,
      assignee: t.assignee,
      status: t.status,
      stageKind: kind(t),
      branch: t.branch,
      updatedAt: t.updatedAt,
      tags: t.tags,
      complexity: t.complexity,
      repoId: t.repoId ?? repos(t.projectId)[0]?.id ?? null,
      tasks: tasksOf(t.id),
      work: timelines.get(t.id)!.timeline,
    })
    return roots.map((t) => ({
      ...row(t),
      lanes: (lanesOf.get(t.id) ?? []).map(({ lane, depth }) => ({ ...row(lane), depth })),
    }))
  }
  return { tickets, rows }
}
