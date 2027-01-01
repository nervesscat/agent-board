import { deflateRawSync, inflateRawSync } from 'node:zlib'

import { and, asc, count, eq, inArray, isNull, or, sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'

import { db, schema } from '#/db'
import { deleteThreadsOf } from './threadRemoval'
import {
  DEFAULT_WORKFLOW_PRESET,
  WORKFLOW_PRESET_DEFS,
  isWorkflowPreset,
  presetIdAsRead,
  readProjectTweaks,
  readWorkflowTags,
  servedCustomWorkflows,
} from '#/lib/workflow'
import {
  cleanKinds,
  DEFAULT_KINDS,
  hasGitSide,
  KINDS,
  type Kind,
  presetPhases,
  principalOf,
} from '#/lib/kinds'
import { type Character, characterOf } from '#/lib/characters'
import { defaultTagSuggestionsFor } from '#/lib/kindWords'
import { DEFAULT_TAG_SUGGESTIONS } from '#/lib/tags'
import { levelSource, offeredPresets } from '#/lib/workflowKinds'
import { LAYOUT_AREAS, LAYOUT_ELEMENTS, mergeLayout } from '#/lib/layout'
import {
  MAX_TAG_LENGTH,
  cleanSuggestions,
  matchTags,
  recentTagCounts,
  tagChoices,
  usedTags,
} from '#/lib/tags'
import { logActivity } from './activity'
import { hostToolsForAgents } from './hostTools'
import { assertMayChangeInstructions, type Changer, setInstructions } from './instructionsHistory'
import { HttpError, notFound } from './http'
import { listNotes } from './notes'
import { layoutShowsModule } from './modules'
import { listAgents } from './projectAgents'
import { listFolders, firstFolder } from './projectFolders'
import { listRepos, unlinkRepoLessPrs } from './repos'
import { stopProjectRuns } from './runs'
import { byProject, type Combined, idsIn, type Picked } from './scope'
import { listStages, stagesOfProjects } from './stages'
import { commentsUnderReviews, removeFilesOf, repliesUnder } from './unattached'
import { attachmentUrl } from './uploads'
import { ensureProjectWorkFolder } from './workFolder'
import { escapeMarkdown } from '#/lib/markdownPlain'

/**
 * The top-level phases a new ticket starts with when its project keeps no list of its own: the
 * implementation, then the hand-off's items in the order the work does them (push before the PR, CI
 * once the PR runs it, the preview, the summary written after the last commit, then the merge).
 * The board ticks Pushed, PR, CI, Preview, Summary and Merged itself (`#/lib/autoPhases`).
 */
export const BUILT_IN_PHASES: readonly string[] = [
  'Implementation',
  'Pushed',
  'PR',
  'CI',
  'Preview',
  'Summary',
  'Merged',
]

/**
 * A project as it is handed out: `defaultPhases` is the list in effect and `layout` the layout in
 * effect (what was saved merged with the elements there are now), never null. A project it saved
 * no list for gets its kinds' preset (`#/lib/kinds`): the built-in list when it has software.
 * `workflowPreset` is the workflow in effect: a stored id whose custom workflow was deleted reads as Standard
 * (the stored id stays in the row), and `workflowFellBack` names that id, null while the stored one stands.
 */
function withPhases<
  T extends Pick<
    schema.Project,
    | 'defaultPhases'
    | 'layout'
    | 'kinds'
    | 'principalKind'
    | 'workflowPreset'
    | 'workflowCustom'
    | 'workflowTweaks'
  >,
>(p: T) {
  // A retired kind id reads as Standard (the migration rewrites the column; the read covers a row it has not reached).
  const stored = presetIdAsRead(p.workflowPreset) as string
  const principal = principalOf(p.kinds, p.principalKind)
  const customs = servedCustomWorkflows(p.workflowCustom, principal, hasGitSide(p.kinds))
  const stands =
    (offeredPresets(p.kinds) as string[]).includes(stored) || customs.some((c) => c.id === stored)
  // The JSON columns as the workflow reads them (a retired kind id reads as Standard, a git step a kind without git
  // has is not served), so the project and the workflow page show the same thing; null for none, as before.
  const tweaks = readProjectTweaks(
    p.workflowTweaks,
    (id) => levelSource(p.kinds, p.principalKind, id),
    principal,
  )
  return {
    ...p,
    workflowPreset: stands ? stored : DEFAULT_WORKFLOW_PRESET,
    workflowFellBack: stands ? null : { id: stored },
    workflowCustom: customs.length ? customs : null,
    workflowTweaks: Object.keys(tweaks).length ? tweaks : null,
    defaultPhases: p.defaultPhases ?? presetPhases(p.kinds) ?? [...BUILT_IN_PHASES],
    layout: mergeLayout(p.layout),
  }
}

/** Whether the board has a project at all. */
export const hasProject = () =>
  db.select({ id: schema.projects.id }).from(schema.projects).limit(1).get() !== undefined

/** Projects with their repos and what they hold, for the top-bar menu and agents' `list_projects`. */
export function listProjects(agent = false) {
  const repos = listRepos()
  // The features' count: a PR's own ticket is in the PR queue only.
  const tickets = countBy(schema.tickets.projectId, schema.tickets, isNull(schema.tickets.prId))
  const prs = countBy(
    schema.prs.projectId,
    schema.prs,
    and(eq(schema.prs.open, true), eq(schema.prs.involvesMe, true)),
  )
  return db
    .select()
    .from(schema.projects)
    .orderBy(asc(schema.projects.name))
    .all()
    .map((p) => ({
      ...seenBy(withPhases(p), agent),
      repos: repos.filter((r) => r.projectId === p.id),
      // A hidden PR queue (by the layout or the kinds) counts no PR.
      counts: {
        tickets: tickets.get(p.id) ?? 0,
        openPrs: layoutShowsModule(p.layout, 'nav.prs', p.kinds) ? (prs.get(p.id) ?? 0) : 0,
      },
    }))
}

/** What a name needs to be drawn as one of the project's agents. */
export interface AgentFace {
  id: number
  name: string
  avatarUrl: string | null
  character: Character
}

/** The agents of these projects by name, each project's its own: a name is a name inside one project. */
function agentFaces(projectIds: readonly number[]): (projectId: number) => AgentFace[] {
  const { id, projectId, name, avatarId, character } = schema.agents
  const of = byProject(
    db
      .select({ id, projectId, name, avatarId, character })
      .from(schema.agents)
      .where(idsIn(projectId, projectIds))
      .orderBy(asc(name))
      .all(),
  )
  return (project) =>
    of(project).map((a) => ({
      id: a.id,
      name: a.name,
      avatarUrl: a.avatarId ? attachmentUrl({ id: a.avatarId }) : null,
      character: characterOf(a),
    }))
}

/**
 * `listProjects` for the interface: with each project's stages in board order and its agents, so the menu,
 * the board, the filters and the names on a page of several projects need no read of each. Agents'
 * `list_projects` leaves them out.
 */
export function listProjectsWithStages(agent = false) {
  const rows = listProjects(agent)
  const ids = rows.map((p) => p.id)
  const stages = stagesOfProjects(ids)
  const agents = agentFaces(ids)
  return rows.map((p) => ({
    ...p,
    agents: agents(p.id),
    stages: stages.get(p.id)!.map(({ key, name, kind, color }) => ({ key, name, kind, color })),
  }))
}

/**
 * What each of these projects holds, for the pages that belong to one project: its agents, the workflow its
 * tickets follow, its repos, its folders (none with a software kind, as `getProjectFull`) and when its
 * instructions last changed. Each table is read once, whatever the number of projects.
 */
export function combinedProjects({ projects, leftOut }: Picked): Combined<ProjectHoldings> {
  const ids = projects.map((p) => p.id)
  const change = schema.projectInstructionChanges
  const agents = agentFaces(ids)
  const folders = byProject(
    db
      .select()
      .from(schema.projectFolders)
      .where(idsIn(schema.projectFolders.projectId, ids))
      .orderBy(asc(schema.projectFolders.position), asc(schema.projectFolders.id))
      .all(),
  )
  // The newest change of each: the last one written.
  const changes = byProject(
    db
      .select({ projectId: change.projectId, at: change.createdAt, by: change.changedBy })
      .from(change)
      .where(
        sql`${change.id} in (select max(id) from ${change} where ${idsIn(change.projectId, ids)} group by project_id)`,
      )
      .all(),
  )
  const repos = byProject(listRepos())
  const items = db
    .select()
    .from(schema.projects)
    .where(idsIn(schema.projects.id, ids))
    .orderBy(asc(schema.projects.name), asc(schema.projects.id))
    .all()
    .map((row): ProjectHoldings => {
      const p = withPhases(row)
      const custom = p.workflowCustom?.find((c) => c.id === p.workflowPreset)
      const [last] = changes(p.id)
      return {
        id: p.id,
        projectId: p.id,
        name: p.name,
        kinds: p.kinds,
        principalKind: p.principalKind,
        agents: agents(p.id),
        workflow: {
          id: p.workflowPreset,
          name: custom?.name ?? workflowLabel(p.workflowPreset),
          custom: custom !== undefined,
        },
        repos: repos(p.id),
        folders: hasGitSide(p.kinds)
          ? []
          : folders(p.id).map(({ id, name, path, position }) => ({ id, name, path, position })),
        instructions: {
          empty: p.instructions.trim() === '',
          changedAt: last?.at ?? null,
          changedBy: last?.by ?? null,
        },
      }
    })
  return { items, projects, leftOut, errors: [] }
}

/** A row of `combinedProjects`. */
export interface ProjectHoldings {
  id: number
  projectId: number
  name: string
  kinds: Kind[]
  principalKind: Kind
  agents: AgentFace[]
  /** `name` is a preset's English label, or the name of the project's own workflow (`custom`). */
  workflow: { id: string; name: string; custom: boolean }
  repos: schema.Repo[]
  folders: { id: number; name: string; path: string; position: number }[]
  /** `changedAt` and `changedBy` are null when no change was recorded. */
  instructions: { empty: boolean; changedAt: string | null; changedBy: string | null }
}

const workflowLabel = (id: string) => (isWorkflowPreset(id) ? WORKFLOW_PRESET_DEFS[id].label : id)

function countBy(
  column: typeof schema.tickets.projectId | typeof schema.prs.projectId,
  table: typeof schema.tickets | typeof schema.prs,
  where?: SQL,
) {
  const q = db.select({ projectId: column, n: count() }).from(table)
  const rows = (where ? q.where(where) : q).groupBy(column).all()
  return new Map(rows.map((r) => [r.projectId, r.n]))
}

export function getProject(id: number) {
  const p = db.select().from(schema.projects).where(eq(schema.projects.id, id)).get()
  if (!p) throw notFound('project')
  return withPhases(p)
}

/**
 * The project plus its repos, its stages in board order and its agents (name, picture, instructions):
 * what agents read before working on it. `usedTags` are the tags its tickets carry (archived and lanes
 * too), most used first, each once in the casing used most: the ones to reuse. `tagWeek` counts the
 * tickets updated in the last week per tag (`recentTagCounts`): the order the tags field offers them.
 * `hostTools` is the last check of the tools on this machine the board runs (null before the first
 * one ends). `folders` are the plain folders of a project with no software kind (none for a project with
 * one: its repos are its work). `workFolder` is the first folder, else the managed work folder, for a
 * project with no software kind.
 */
export function getProjectFull(id: number, agent = false) {
  const project = getProject(id)
  const tickets = projectTagRows([id])
  return seenBy(
    {
      ...project,
      // Where the work of a project with no git side is kept: its first folder, else the managed one.
      workFolder: hasGitSide(project.kinds) ? null : (firstFolder(id)?.path ?? ensureProjectWorkFolder(id)),
      folders: hasGitSide(project.kinds) ? [] : listFolders(id),
      usedTags: usedTags(tickets.map((t) => t.tags)),
      // The tag map that picks a ticket's workflow by its tags (set by agents: set_workflow_tags).
      workflowTags: readWorkflowTags(project.workflowTags),
      tagWeek: recentTagCounts(tickets, new Date()),
      repos: listRepos(id),
      stages: listStages(id),
      agents: listAgents(id),
      notes: listNotes(id),
      hostTools: hostToolsForAgents(),
    },
    agent,
  )
}

/**
 * A project as this caller may see it. The free-text resume command is the human's: an agent gets it as ''
 * and learns only whether one is set (`resumeCommandSet`), whichever route or tool it asks through.
 */
export function seenBy<T extends { resumeCommand: string }>(project: T, agent: boolean) {
  return {
    ...project,
    resumeCommand: agent ? '' : project.resumeCommand,
    resumeCommandSet: project.resumeCommand.trim() !== '',
  }
}

function projectTagRows(projectIds: readonly number[]) {
  return db
    .select({ tags: schema.tickets.tags, updatedAt: schema.tickets.updatedAt })
    .from(schema.tickets)
    .where(idsIn(schema.tickets.projectId, projectIds))
    .orderBy(asc(schema.tickets.id))
    .all()
}

export type ProjectFull = ReturnType<typeof getProjectFull>

/** How many tags a page of `projectTags` holds unless asked for fewer, and the most it holds. */
export const TAGS_PAGE = 20
export const TAGS_PAGE_MAX = 50

/**
 * Where a page of `projectTags` goes on from: the tags the pages before it gave, each in lower case,
 * packed into a URL-safe string. Empty is the first page.
 */
const tagsCursor = (sent: readonly string[]) =>
  sent.length ? deflateRawSync(JSON.stringify(sent.map((t) => t.toLowerCase()))).toString('base64url') : ''

// Unpacked, a cursor holds a few kilobytes at most: more is no cursor `tagsCursor` made.
const CURSOR_MAX_BYTES = 1 << 20

const TagsCursor = z
  .string()
  .max(65_536)
  .regex(/^[\w-]*$/, 'not a cursor')
  .transform((raw, ctx) => {
    if (!raw) return new Set<string>()
    try {
      const text = inflateRawSync(Buffer.from(raw, 'base64url'), { maxOutputLength: CURSOR_MAX_BYTES })
      const sent = z.array(z.string()).safeParse(JSON.parse(text.toString('utf8')))
      if (sent.success) return new Set(sent.data)
    } catch {
      // Not packed by `tagsCursor`: said below.
    }
    ctx.addIssue({ code: 'custom', message: 'not a cursor' })
    return z.NEVER
  })

export const TagsQuery = z.object({
  q: z.string().max(200).default(''),
  include: z.string().max(200).default(''),
  cursor: TagsCursor.prefault(''),
  // More than a page holds is a page that full, not a mistake.
  limit: z
    .number()
    .int()
    .min(1)
    .default(TAGS_PAGE)
    .transform((n) => Math.min(n, TAGS_PAGE_MAX)),
})
export type TagsQuery = z.input<typeof TagsQuery>

/**
 * One page of the tags the project offers to filter by, as the tag filter lists them: its suggestions,
 * then the tags its tickets carry, each once in the casing to reuse, most used in the last week first
 * (`tagChoices`). `include`, a tag none of those is in any casing (one from a link), goes first. `q`
 * keeps the tags it soft-matches (`matchTags`). `next` is the cursor of the page after, null after
 * the last.
 *
 * The list is built again for every page, and its order moves when a ticket's tags change, so a page
 * is not a slice at an offset (that would give a tag that moved down again and miss one that moved
 * up): the cursor carries the tags already given, and a page is the first `limit` of the others. No
 * tag comes twice in any casing, and every tag still offered comes before `next` is null.
 */
export function projectTags(projectId: number, query: z.output<typeof TagsQuery>) {
  getProject(projectId)
  return tagsOf([projectId], query)
}

/** `projectTags` over several projects as one list: each tag once, in the casing used most in all of them. */
export const combinedTags = ({ projects }: Picked, query: z.output<typeof TagsQuery>) =>
  tagsOf(
    projects.map((p) => p.id),
    query,
  )

function tagsOf(
  projectIds: readonly number[],
  { q, include, cursor: sent, limit }: z.output<typeof TagsQuery>,
) {
  const suggestions = db
    .select({ tags: schema.projects.tagSuggestions })
    .from(schema.projects)
    .where(idsIn(schema.projects.id, projectIds))
    .orderBy(asc(schema.projects.name), asc(schema.projects.id))
    .all()
  const tickets = projectTagRows(projectIds)
  const tags = tagChoices(
    suggestions.flatMap((p) => p.tags),
    usedTags(tickets.map((t) => t.tags)),
    [],
    recentTagCounts(tickets, new Date()),
  )
  const extra = include.trim()
  const known = !extra || tags.some((t) => t.toLowerCase() === extra.toLowerCase())
  const rest = matchTags(known ? tags : [extra, ...tags], q).filter((t) => !sent.has(t.toLowerCase()))
  const page = rest.slice(0, limit)
  return { tags: page, next: rest.length > limit ? tagsCursor([...sent, ...page]) : null }
}

/**
 * A new project. Instructions that are not empty are its first change of them (instructionsHistory.ts),
 * from '' to the text: only `who` as the human or an orchestrator sets them, kept pending for an
 * orchestrator; a worker is refused and nothing is made. Without `who` the caller is taken for a worker.
 */
export function createProject(
  input: { name: string; instructions?: string; kinds?: Kind[]; principalKind?: Kind },
  actor: string,
  who: Changer = { name: actor, role: 'worker' },
) {
  const instructions = input.instructions || ''
  if (instructions) assertMayChangeInstructions(who)
  const kinds = kindsOf(input.kinds ?? DEFAULT_KINDS)
  if (input.principalKind !== undefined && !kinds.includes(input.principalKind))
    throw new HttpError(400, `principalKind: ${input.principalKind} is not one of the project's kinds`)
  const principalKind = principalOf(kinds, input.principalKind ?? null)
  return db.transaction(() => {
    const row = db
      .insert(schema.projects)
      .values({
        name: input.name,
        instructions: '',
        kinds,
        principalKind,
        workflowPreset: DEFAULT_WORKFLOW_PRESET,
        // The tags offered first: the built-in ones, in the words of its kinds (`#/lib/kindWords`).
        tagSuggestions: defaultTagSuggestionsFor(kinds, principalKind, DEFAULT_TAG_SUGGESTIONS),
      })
      .returning()
      .get()
    logActivity({
      projectId: row.id,
      actor,
      kind: 'project',
      text: `created project ${escapeMarkdown(row.name)}`,
      refType: 'project',
      refId: row.id,
    })
    if (instructions) setInstructions(row.id, instructions, who)
    return withPhases({ ...row, instructions })
  })
}

/** A project's kinds, each once and in KINDS order; a list with no kind in it is a 400. */
function kindsOf(kinds: readonly string[]): Kind[] {
  const clean = cleanKinds(kinds)
  if (!clean) throw new HttpError(400, `kinds: give one or more of ${KINDS.join(', ')}`)
  return clean
}

/** The tags offered under every ticket's tags field, as REST and MCP take them; [] offers none of the project's own. */
export const TagSuggestions = z
  .array(
    z
      .string()
      .trim()
      .min(1)
      .max(MAX_TAG_LENGTH)
      .refine((t) => !t.includes(','), 'a tag cannot have a comma'),
  )
  .max(50)

/**
 * A project's layout as REST takes it: its elements in order, each with its area and whether it is
 * hidden. Ids and areas are checked as it is merged, not here: an id or an area the board no longer
 * knows is dropped or put back rather than refused. Null goes back to the defaults.
 */
export const LayoutBody = z
  .array(
    z.object({
      id: z.string().max(100),
      area: z.string().max(40),
      hidden: z.boolean().optional(),
    }),
  )
  .max(LAYOUT_ELEMENTS.length * LAYOUT_AREAS.length)
  .nullable()

/**
 * `defaultPhases`: the names trimmed, null for the built-in list again. `tagSuggestions`: trimmed,
 * blanks and repeats in any casing left out; [] stays empty. `instructions` go through their history
 * (instructionsHistory.ts): only `who` as the human or an orchestrator changes them, and a worker's
 * patch that has them is refused whole. Without `who` the caller is taken for a worker.
 * `workStage`: the key of the active stage work starts in (claiming, a status `in_progress` or
 * `active`), null for the first active stage; anything else is a 400. `stallMinutes`: how long an active ticket
 * may go without a work event before it reads as stalled (the caller checks the range). `waitingLongDays`: how
 * many days a ticket may wait in a review stage or in To do before Needs you lists it (the caller checks the range). `layout`: kept
 * as it is in effect (`mergeLayout`: unknown ids dropped, locked elements shown), null for the defaults
 * again.
 */
export function updateProject(
  id: number,
  patch: Partial<
    Pick<
      schema.Project,
      | 'name'
      | 'instructions'
      | 'defaultPhases'
      | 'tagSuggestions'
      | 'stallMinutes'
      | 'waitingLongDays'
      | 'layout'
      | 'workStage'
      | 'kinds'
      | 'principalKind'
      | 'resumeCommand'
      | 'resumeTimeoutMinutes'
      | 'resumeTemplate'
      | 'resumeTemplateBy'
      | 'resumeTemplateAt'
    >
  >,
  actor: string,
  who: Changer = { name: actor, role: 'worker' },
) {
  const before = getProject(id)
  const { defaultPhases, tagSuggestions, instructions, layout, kinds, principalKind, ...rest } = patch
  if (instructions !== undefined) assertMayChangeInstructions(who)
  const nextKinds = kinds !== undefined ? kindsOf(kinds) : before.kinds
  if (principalKind !== undefined && !nextKinds.includes(principalKind))
    throw new HttpError(400, `principalKind: ${principalKind} is not one of the project's kinds`)
  // The principal is the first of the kinds unless the human names one of them; a kind removed hands it on.
  const nextPrincipal = principalOf(nextKinds, principalKind ?? before.principalKind)
  if (rest.workStage != null) {
    const stage = listStages(id).find((s) => s.key === rest.workStage)
    if (stage?.kind !== 'active')
      throw new HttpError(
        400,
        `workStage: "${rest.workStage}" is not an active stage of this project; give an active stage's key, or null for the first active stage`,
      )
  }
  const set = {
    ...rest,
    ...(defaultPhases !== undefined && { defaultPhases: defaultPhases?.map((name) => name.trim()) ?? null }),
    ...(tagSuggestions !== undefined && { tagSuggestions: cleanSuggestions(tagSuggestions) }),
    ...(layout !== undefined && { layout: layout && mergeLayout(layout) }),
    ...(kinds !== undefined && { kinds: nextKinds }),
    ...((kinds !== undefined || principalKind !== undefined) && { principalKind: nextPrincipal }),
  }
  return db.transaction(() => {
    if (instructions !== undefined) setInstructions(id, instructions, who)
    if (Object.keys(set).length === 0) return getProject(id)
    const row = db.update(schema.projects).set(set).where(eq(schema.projects.id, id)).returning().get()!
    // A repo-less ticket is on the project's first repo only where the project has a git side, so a change
    // of that side leaves the PR numbers those tickets hold naming no PR of their repo: they go.
    if (kinds !== undefined && hasGitSide(before.kinds) !== hasGitSide(row.kinds)) unlinkRepoLessPrs(id)
    logActivity({
      projectId: id,
      actor,
      kind: 'project',
      text: `updated project ${escapeMarkdown(row.name)}`,
      refType: 'project',
      refId: id,
    })
    return withPhases(row)
  })
}

/**
 * Picks the resume template the board runs for the project (`null` or '' is off), and records who picked it
 * and when. Free text (resumeCommand) is not touched: a command set by the human wins over the template.
 */
export function setResumeTemplate(id: number, template: string | null, actor: string) {
  return updateProject(
    id,
    { resumeTemplate: template ?? '', resumeTemplateBy: actor, resumeTemplateAt: new Date().toISOString() },
    actor,
  )
}

export async function deleteProject(id: number, actor: string) {
  const p = getProject(id)
  // The files of its tickets, their posts and its reports go with it: removed before the rows.
  const tickets = db
    .select({ id: schema.tickets.id })
    .from(schema.tickets)
    .where(eq(schema.tickets.projectId, id))
  await removeFilesOf(
    db
      .select({ storedAs: schema.attachments.storedAs })
      .from(schema.attachments)
      .where(
        or(
          inArray(schema.attachments.ticketId, tickets),
          inArray(
            schema.attachments.updateId,
            db
              .select({ id: schema.updates.id })
              .from(schema.updates)
              .where(inArray(schema.updates.ticketId, tickets)),
          ),
          inArray(
            schema.attachments.reportId,
            db.select({ id: schema.reports.id }).from(schema.reports).where(eq(schema.reports.projectId, id)),
          ),
          inArray(schema.attachments.commentId, repliesUnder(tickets)),
          inArray(schema.attachments.commentId, commentsUnderReviews(eq(schema.reviewResults.projectId, id))),
        ),
      )
      .all(),
  )
  // Stopped once its files are gone and right before the rows: a run started while they are removed stops too.
  stopProjectRuns(id, actor)
  // The replies under its posts and the comments under its review results go with it: no foreign key reaches them.
  deleteThreadsOf(db, eq(schema.tickets.projectId, id), eq(schema.reviewResults.projectId, id))
  db.delete(schema.projects).where(eq(schema.projects.id, id)).run()
  logActivity({ projectId: null, actor, kind: 'project', text: `deleted project ${escapeMarkdown(p.name)}` })
}
