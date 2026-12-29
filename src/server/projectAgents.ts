import { and, asc, eq, like, sql } from 'drizzle-orm'

import { db, schema } from '#/db'
import { logActivity } from './activity'
import { listActors } from './actors'
import { HttpError, notFound } from './http'
import { getProject } from './projects'
import commonReportTemplate from './skill/review/run-reports/common.md?raw'
import { attachmentUrl, getAttachment } from './uploads'
import { carryAgentDelete, carryAgentRename } from './workflowAgents'
import { type Character, characterOf, nextCharacter } from '#/lib/characters'
import { escapeMarkdown } from '#/lib/markdownPlain'

/**
 * A project's agents: personas the human defines (name, picture, instructions). A connected agent (a
 * agent token, the orchestrator) works a ticket reserved for one by briefing a subagent with its
 * instructions, and posts the work under its name with `as`.
 */

export type ProjectAgent = ReturnType<typeof view>

/** Letters, digits, `-` and `_`, so `@name` in a thread can be told apart from the text around it. */
const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/

/**
 * The run report template every agent starts with: the common part every template carries (shipped
 * with the review bundle beside the agents' own templates). An agent gets one of its own on the Team page.
 */
export const commonRunReportTemplate = commonReportTemplate.replace(/\r\n/g, '\n')

const view = (a: schema.Agent) => ({
  ...a,
  avatarUrl: a.avatarId ? attachmentUrl({ id: a.avatarId }) : null,
  character: characterOf(a),
  // An agent added before templates were stored reads back as the common part.
  reportTemplate: a.reportTemplate || commonRunReportTemplate,
})

export function listAgents(projectId: number) {
  return db
    .select()
    .from(schema.agents)
    .where(eq(schema.agents.projectId, projectId))
    .orderBy(asc(schema.agents.name))
    .all()
    .map(view)
}

export function getAgent(id: number) {
  const a = db.select().from(schema.agents).where(eq(schema.agents.id, id)).get()
  if (!a) throw notFound('agent')
  return view(a)
}

/** The project's agent with this name, any casing; null when the name is not one of them. */
export function findAgent(projectId: number, name: string) {
  const n = name.trim().toLowerCase()
  return n ? (listAgents(projectId).find((a) => a.name.toLowerCase() === n) ?? null) : null
}

/** The agent a connected agent wants to speak as: it must be one of the project's. */
export function actingAs(projectId: number, name: string) {
  const agent = findAgent(projectId, name)
  if (!agent)
    throw new HttpError(400, `"${name}" is not one of this project's agents; get_project lists them`)
  return agent
}

/** `@name` mentions in a body, lowercased, each once. */
export function mentions(body: string): string[] {
  return [
    ...new Set([...body.matchAll(/(?<![\w@])@([A-Za-z0-9][A-Za-z0-9_-]*)/g)].map((m) => m[1]!.toLowerCase())),
  ]
}

function checkName(projectId: number, name: string, self?: number) {
  if (!NAME.test(name))
    throw new HttpError(400, 'a name is 1–40 letters, digits, - or _, starting with a letter or digit')
  const n = name.toLowerCase()
  if (listAgents(projectId).some((a) => a.id !== self && a.name.toLowerCase() === n))
    throw new HttpError(409, `this project already has an agent called ${name}`)
  // An agent token or the human with the same name would make every assignee and author ambiguous.
  if (listActors().some((a) => a.name.toLowerCase() === n))
    throw new HttpError(409, `${name} already signs in to the board; pick another name`)
}

function checkAvatar(avatarId: number | null | undefined) {
  if (!avatarId) return
  const a = getAttachment(avatarId)
  if (!a.mime.startsWith('image/')) throw new HttpError(400, 'the picture must be an image')
}

export function createAgent(
  projectId: number,
  input: {
    name: string
    instructions?: string
    delegation?: string
    reportTemplate?: string
    avatarId?: number | null
    character?: Character
  },
  actor: string,
) {
  getProject(projectId)
  const name = input.name.trim()
  checkName(projectId, name)
  checkAvatar(input.avatarId)
  const row = db
    .insert(schema.agents)
    .values({
      projectId,
      name,
      instructions: input.instructions ?? '',
      delegation: input.delegation ?? '',
      reportTemplate: input.reportTemplate ?? commonRunReportTemplate,
      avatarId: input.avatarId ?? null,
      // One with a picture gets one too: it is there the day the picture goes.
      character: input.character ?? nextCharacter(listAgents(projectId).map((a) => a.character)),
      createdBy: actor,
    })
    .returning()
    .get()
  logActivity({
    projectId,
    actor,
    kind: 'agent',
    text: `added agent ${escapeMarkdown(name)}`,
    refType: 'agent',
    refId: row.id,
  })
  return view(row)
}

/** The tickets held under an agent's name, in any casing: a session named like it claims in its own spelling. */
const heldBy = (name: string) => sql`lower(${schema.tickets.assignee}) = lower(${name})`

/** A rename carries the tickets reserved for the agent along; past updates keep the name they were posted under. */
export function updateAgent(
  id: number,
  patch: {
    name?: string
    instructions?: string
    delegation?: string
    reportTemplate?: string
    avatarId?: number | null
    character?: Character
  },
  actor: string,
) {
  const before = getAgent(id)
  const name = patch.name?.trim()
  if (name !== undefined && name !== before.name) checkName(before.projectId, name, id)
  checkAvatar(patch.avatarId)
  const row = db
    .update(schema.agents)
    .set({ ...patch, ...(name !== undefined ? { name } : {}), updatedAt: new Date().toISOString() })
    .where(eq(schema.agents.id, id))
    .returning()
    .get()!
  if (name && name !== before.name)
    db.update(schema.tickets)
      .set({ assignee: name })
      .where(and(eq(schema.tickets.projectId, before.projectId), heldBy(before.name)))
      .run()
  if (name && name !== before.name) carryAgentRename(before.projectId, before.name, name)
  logActivity({
    projectId: before.projectId,
    actor,
    kind: 'agent',
    text:
      name && name !== before.name
        ? `renamed agent ${escapeMarkdown(before.name)} to ${escapeMarkdown(name)}`
        : `updated agent ${escapeMarkdown(row.name)}`,
    refType: 'agent',
    refId: id,
  })
  return view(row)
}

/**
 * What an agent's name, as it was written at a time, is called now. A rename leaves past posts under the old name;
 * its line in the activity (written by `updateAgent`) says when the old name became the new one, so a name written
 * before it follows it, through every later rename. One written after it is not the renamed agent's: the old name may
 * be another agent's by then.
 */
export function currentNames(projectId: number) {
  const renames = db
    .select({ text: schema.activity.text, at: schema.activity.createdAt })
    .from(schema.activity)
    .where(
      and(
        eq(schema.activity.projectId, projectId),
        eq(schema.activity.kind, 'agent'),
        like(schema.activity.text, 'renamed agent %'),
      ),
    )
    .orderBy(asc(schema.activity.id))
    .all()
    .flatMap(({ text, at }) => {
      // A name has no spaces, and its line escapes at most a _ in it.
      const names = /^renamed agent (\S+) to (\S+)$/.exec(text.replaceAll('\\', ''))
      return names ? [{ from: names[1]!.toLowerCase(), to: names[2]!, at }] : []
    })
  return (name: string, writtenAt: string) =>
    renames.reduce((now, r) => (r.at >= writtenAt && now.toLowerCase() === r.from ? r.to : now), name)
}

/** Its reserved tickets go back to being shared and unassigned. */
export function deleteAgent(id: number, actor: string) {
  const a = getAgent(id)
  db.update(schema.tickets)
    .set({ assignee: '' })
    .where(and(eq(schema.tickets.projectId, a.projectId), heldBy(a.name)))
    .run()
  db.delete(schema.agents).where(eq(schema.agents.id, id)).run()
  carryAgentDelete(a.projectId, a.name)
  logActivity({
    projectId: a.projectId,
    actor,
    kind: 'agent',
    text: `removed agent ${escapeMarkdown(a.name)}`,
  })
}
