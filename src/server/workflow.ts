import { randomUUID } from 'node:crypto'

import { eq } from 'drizzle-orm'

import { db, schema } from '#/db'
import { COMPLEXITIES, type Complexity } from '#/lib/constants'
import { hasGitSide, principalOf, type Kind } from '#/lib/kinds'
import {
  CUSTOM_ID_PREFIX,
  WORKFLOW_PRESET_DEFS,
  applyTagPatch,
  customNameProblem,
  customMayHaveStep,
  customSource,
  DEFAULT_WORKFLOW_PRESET,
  GIT_STEP_IDS,
  isWorkflowPreset,
  normalizeTweaks,
  pickWorkflow,
  isCustomWorkflowId,
  presetIdAsRead,
  readCustomWorkflows,
  readProjectTweaks,
  readWorkflowTags,
  resolveWorkflow,
  servedCustomWorkflows,
  validateTweaks,
  type CustomWorkflow,
  type FlowState,
  type PresetTweak,
  type ProjectTweaks,
  type RetiredKindPresetId,
  type ResolvedStep,
  type ResolvedSubStep,
  type TeamAgentRef,
  type ResolvedWorkflow,
  type WorkflowPresetId,
  type WorkflowRef,
  type WorkflowTags,
} from '#/lib/workflow'
import { levelSource, offeredPresets } from '#/lib/workflowKinds'
import { escapeMarkdown } from '#/lib/markdownPlain'
import { logActivity } from './activity'
import { chartForWorkflow, type WorkflowChart } from './decisionCharts'
import { HttpError, notFound } from './http'
import type { Changer } from './instructionsHistory'
import { listAgents } from './projectAgents'
import { assertMayChangeWorkflow, recordWorkflowWrite, snapshotOf } from './workflowHistory'

/**
 * A project's workflow: which preset its tickets' agents follow (`projects.workflowPreset`), what the
 * human changed in each preset (`projects.workflowTweaks`), and the preset a ticket names instead
 * (`tickets.workflowPreset`). The rules and the tree are `#/lib/workflow`; this reads and writes them,
 * and renders the text an agent follows (`renderWorkflowText`, served by `get_workflow`). The Team agent
 * each step runs is read from the project's agents (`projectAgents`) on every call and handed to the pure
 * module by name, so a rename or a delete shows in the next read.
 *
 * Everything is read from the database on each call, so a change shows in the next read. A level (light to maximum)
 * is the variant of the project's principal kind (`levelSource`): software's cycle, or the kind without git's own.
 */

/** The step procedures: one markdown per catalogue step (and per level variant), served only here. */
const procedureFiles = import.meta.glob<string>('./skill/workflow/*.md', {
  query: '?raw',
  import: 'default',
  eager: true,
})

const clean = (text: string) => text.replace(/\r\n/g, '\n').trim()

/** The variants a preset's procedure builds on, in order: Maximum is Thorough plus its own, so it is served both. */
const VARIANT_CHAIN: Record<WorkflowPresetId, readonly WorkflowPresetId[]> = {
  light: ['light'],
  standard: [],
  thorough: ['thorough'],
  maximum: ['thorough', 'maximum'],
  content: [],
}

const TAG = /\{\{(if !?\w+|else|end)\}\}/g

/**
 * Reads the conditions of a procedure against what runs for the ticket. A block
 * `{{if intent}}...{{else}}...{{end}}` (the else part optional, `{{if !intent}}` for the flag not holding,
 * blocks may nest) keeps its first part when the named flag of the workflow's `flow` holds and its else part when it does not, so a procedure never
 * asks for a step the same text lists as skipped.
 */
export function applyFlow(text: string, flow: FlowState): string {
  const tags = [...text.matchAll(TAG)]
  let pos = 0
  let n = 0
  // Reads up to the next else or end of the block being read (or the end of the text), and says which.
  const part = (keep: boolean): { out: string; stop: 'else' | 'end' | null } => {
    let out = ''
    for (;;) {
      const tag = tags[n]
      if (!tag) {
        if (keep) out += text.slice(pos)
        pos = text.length
        return { out, stop: null }
      }
      if (keep) out += text.slice(pos, tag.index)
      pos = tag.index + tag[0].length
      // A tag alone at the start of a line takes its line break with it, so a block leaves no blank line.
      if ((tag.index === 0 || text[tag.index - 1] === '\n') && text[pos] === '\n') pos++
      n++
      const word = tag[1]!
      if (word === 'else' || word === 'end') return { out, stop: word }
      const negated = word.startsWith('if !')
      const name = word.slice(negated ? 4 : 3)
      if (!(name in flow)) throw new Error(`a workflow procedure names the unknown condition "${name}"`)
      const holds = flow[name as keyof FlowState] !== negated
      const yes = part(keep && holds)
      let stop = yes.stop
      let no = ''
      if (stop === 'else') {
        const rest = part(keep && !holds)
        no = rest.out
        stop = rest.stop
      }
      if (stop !== 'end')
        throw new Error(`a workflow procedure has a condition on "${name}" that is never closed`)
      out += yes.out + no
    }
  }
  const top = part(true)
  if (top.stop) throw new Error(`a workflow procedure has a stray {{${top.stop}}}`)
  return top.out
}

/**
 * A step's procedure: its file, then the level's variants of it when there are (`review.light.md`), read against what
 * runs for the ticket. A kind without git (its level's `kind`) shares one `<step>.files.md` per step, which replaces the
 * base file (Content has its own `<step>.content.md` set); a step with no such file (the brief, the delivery) has its base
 * file, which names no git step. A kind without git with a git step among its steps takes the base claim, build, tests,
 * gate and hand-off, which set up and write the worktree.
 */
/** The steps whose procedure a kind without git with a git step takes from software (their files wording is the kind's alone). */
const GIT_PROCEDURE_STEPS: readonly string[] = ['claim', 'build', 'tests', 'gate', 'handoff']

export function stepProcedure(
  stepId: string,
  preset: WorkflowPresetId,
  flow: FlowState,
  kind: Kind = 'software',
): string {
  const base = procedureFiles[`./skill/workflow/${stepId}.md`]
  if (base === undefined) throw new Error(`the workflow has no procedure file for ${stepId}`)
  // A kind's claim sets up no repository and its build writes into the ticket's files, unless a git step is among its
  // steps: then they are the software claim, build and gate (the gate runs the checks on the code).
  if (kind !== 'software' && !(GIT_PROCEDURE_STEPS.includes(stepId) && flow.git)) {
    const own = procedureFiles[`./skill/workflow/${stepId}.files.md`]
    if (own !== undefined) return applyFlow(clean(own), flow).trim()
  }
  if (preset === 'content' && !(GIT_PROCEDURE_STEPS.includes(stepId) && flow.git)) {
    const own = procedureFiles[`./skill/workflow/${stepId}.content.md`]
    if (own !== undefined) return applyFlow(clean(own), flow).trim()
  }
  const variants = VARIANT_CHAIN[preset].flatMap((id) => {
    const variant = procedureFiles[`./skill/workflow/${stepId}.${id}.md`]
    return variant === undefined ? [] : [clean(variant)]
  })
  return [clean(base), ...variants].map((part) => applyFlow(part, flow).trim()).join('\n\n')
}

export const WORKFLOW_SOFTWARE_ONLY =
  'the workflow module is for software projects: this project has no git side'

/** The id (a preset's, or a custom workflow's) of the preset or workflow the id names, when the project offers it. */
const known = (valid: readonly string[], id: unknown): id is string =>
  typeof id === 'string' && valid.includes(id)

function projectRow(projectId: number) {
  const row = db.select().from(schema.projects).where(eq(schema.projects.id, projectId)).get()
  if (!row) throw notFound('project')
  return row
}

/** The names of the project's Team agents, as the Team page spells them. */
export const teamNames = (projectId: number): string[] => listAgents(projectId).map((a) => a.name)

/**
 * The workflow the project's tickets follow (`active`, a level's or a custom workflow's; a stored one whose workflow
 * was deleted reads as Standard, and `fellBack` names it), the saved tweaks of each level as they read today (stale
 * ones cleaned) and the project's own workflows. A stored retired kind id reads as Standard.
 */
export function projectWorkflow(projectId: number) {
  const row = projectRow(projectId)
  const principal = principalOf(row.kinds, row.principalKind)
  // A project's own workflows, whatever its kinds: the page lists them, so its owner can rename or delete them. A project
  // with no software kind is served them without the git steps a copy made while software was listed still stores.
  const storedCustoms = servedCustomWorkflows(row.workflowCustom, principal, hasGitSide(row.kinds))
  // The levels the kinds offer, then the project's own workflows: what a ticket or the project may name.
  const valid: string[] = [...offeredPresets(row.kinds), ...storedCustoms.map((c) => c.id)]
  const stored = presetIdAsRead(row.workflowPreset) as string
  // A stored custom workflow that no row holds any more was deleted; any other stored id the kinds no longer offer.
  const deleted = isCustomWorkflowId(stored) && !storedCustoms.some((c) => c.id === stored)
  return {
    active: known(valid, stored) ? stored : DEFAULT_WORKFLOW_PRESET,
    fellBack: known(valid, stored) ? null : { id: stored },
    followedDeleted: deleted,
    tweaks: readProjectTweaks(
      row.workflowTweaks,
      (id) => levelSource(row.kinds, row.principalKind, id),
      principal,
    ),
    customs: storedCustoms,
    storedCustoms,
    tags: readWorkflowTags(row.workflowTags),
    valid,
    principal,
    kinds: row.kinds,
    principalKind: row.principalKind,
    software: hasGitSide(row.kinds),
  }
}

type ProjectWorkflow = ReturnType<typeof projectWorkflow>

/**
 * A level of the project as its tickets follow it: the principal kind's version of it, with the steps the project gives
 * it (its software secondary's git steps). The kinds of the project are read from its row, so a level id means the same
 * variant wherever it is served.
 */
/** A level of the project, as a source: the variant its principal kind gives it. */
const levelOf = (w: ProjectWorkflow, id: WorkflowPresetId): WorkflowRef =>
  levelSource(w.kinds, w.principalKind, id)

/** A preset or a custom workflow of the project: what to resolve (`source`) and the tweak saved for it. */
function findWorkflow(w: ProjectWorkflow, id: string) {
  if (isWorkflowPreset(id)) return { source: levelOf(w, id), tweak: w.tweaks[id] as unknown, custom: null }
  const custom = w.customs.find((c) => c.id === id)
  if (!custom) return null
  return {
    source: customSource(custom, w.principal, w.software) as WorkflowRef,
    tweak: custom.tweak as unknown,
    custom,
  }
}

/** Which rule picked the workflow a ticket follows (`pickWorkflow`), or `project` for the project's as such. */
type WorkflowSource = 'own' | 'tag' | 'project'

/** The ids a workflow can be named by in this project: the presets its kinds offer, then its own workflows. */
const validIds = (w: ProjectWorkflow) => w.valid
const unknownWorkflow = (field: string, w: ProjectWorkflow) =>
  new HttpError(400, `${field}: one of ${validIds(w).join(', ')}`)

/** The label of a workflow of the project, or its id when it is gone. */
const labelOf = (w: ProjectWorkflow, id: string) =>
  isWorkflowPreset(id) ? WORKFLOW_PRESET_DEFS[id].label : (w.customs.find((c) => c.id === id)?.name ?? id)

/** What a workflow of the project is called. */
export const workflowLabel = (projectId: number, id: string): string =>
  labelOf(projectWorkflow(projectId), id)

/** One workflow of the project resolved with its tweaks, for a ticket of `complexity` (null: the workflow as such). */
export function resolveFor(projectId: number, id: string, complexity: Complexity | null = null) {
  const w = projectWorkflow(projectId)
  const found = findWorkflow(w, id) ?? findWorkflow(w, DEFAULT_WORKFLOW_PRESET)!
  return resolveWorkflow(found.source, found.tweak, complexity, teamNames(projectId), w.tweaks.holders)
}

/**
 * The workflows of the project: every preset with its tweaks, its rounds and its steps as a tree (resolved with
 * no complexity: nothing is dropped for being low; `skipsOnLow` says what is), then the project's own, each node
 * with the Team agent that runs it, `active` (the id the tickets follow, `fellBack` the deleted one it stood
 * for) and `team`: the names of the project's Team agents, for the picker of a node, and `holders`: the
 * default-role holders (see `TeamHolders`). An entry with `custom` set is a project's own workflow and says
 * which preset it descends from.
 */
export function workflowOverview(projectId: number) {
  const w = projectWorkflow(projectId)
  const team = teamNames(projectId)
  const entry = (id: string) => {
    // A stored custom workflow of a project with no software kind is listed too, to be renamed or deleted.
    const found =
      findWorkflow(w, id) ??
      (() => {
        const custom = w.storedCustoms.find((c) => c.id === id)!
        return {
          source: customSource(custom, w.principal, w.software) as WorkflowRef,
          tweak: custom.tweak as unknown,
          custom,
        }
      })()
    const r = resolveWorkflow(found.source, found.tweak, null, team, w.tweaks.holders)
    return {
      id,
      label: r.label,
      description: r.description,
      // The kind whose version of the level this is: software's levels keep the Workflow page's own words for them.
      kind: r.kind,
      // Offered to the project: its kinds offer the preset, or it is one of the project's own (software).
      offered: validIds(w).includes(id),
      custom: found.custom ? { base: found.custom.base, mergeCheck: found.custom.mergeCheck } : null,
      pickable: isWorkflowPreset(id) ? WORKFLOW_PRESET_DEFS[id].pickable || !w.software : true,
      tweaked: r.tweaked,
      tweaks: r.tweak,
      rounds: r.rounds,
      defaultRounds: r.defaultRounds,
      order: r.order,
      defaultOrder: r.defaultOrder,
      steps: r.steps,
    }
  }
  return {
    active: w.active,
    fellBack: w.fellBack,
    followedDeleted: w.followedDeleted,
    team,
    holders: w.tweaks.holders ?? {},
    tags: w.tags,
    presets: [
      ...validIds(w),
      // Content the project followed and no longer offers (no software kind) is listed as not offered, so its page says so.
      ...(w.fellBack?.id === 'content' ? ['content'] : []),
      ...w.storedCustoms.map((c) => c.id).filter((id) => !validIds(w).includes(id)),
    ].map(entry),
  }
}

/**
 * Sets the project's tag map: `input.tags` is a patch (a tag set to a workflow id, a tag set to null removed, the
 * tags it does not name left as they are). It is the only writer of the map and changes nothing else of the
 * workflow: not a step, the project's own workflow, its tweaks or its custom workflows. A patch that breaks a
 * rule is a 400 naming the problems, and nothing is saved. Returns the map as stored.
 */
export function setWorkflowTags(projectId: number, input: unknown, who: Changer): WorkflowTags {
  assertMayChangeWorkflow(who)
  const before = snapshotOf({ projectId, ticketId: null })
  const w = projectWorkflow(projectId)
  const body = (typeof input === 'object' && input !== null ? input : {}) as { tags?: unknown }
  const checked = applyTagPatch(w.tags, body.tags, validIds(w))
  if (!checked.ok) throw new HttpError(400, checked.errors.join('; '))
  if (JSON.stringify(checked.tags) !== JSON.stringify(w.tags)) {
    db.update(schema.projects)
      .set({ workflowTags: Object.keys(checked.tags).length ? checked.tags : null })
      .where(eq(schema.projects.id, projectId))
      .run()
    const named = Object.keys(body.tags as Record<string, unknown>).join(', ')
    logWrite(projectId, who, before, `set the workflow tags: ${escapeMarkdown(named)}`)
  }
  return checked.tags
}

/** Sets which workflow (a preset or one of the project's own) the project's tickets follow: the human's or an orchestrator's. */
export function setActivePreset(projectId: number, requested: string, who: Changer) {
  assertMayChangeWorkflow(who)
  const before = snapshotOf({ projectId, ticketId: null })
  const w = projectWorkflow(projectId)
  // A retired kind id is stored as Standard.
  const preset = presetIdAsRead(requested) as string
  if (!known(w.valid, preset)) throw unknownWorkflow('preset', w)
  if (projectRow(projectId).workflowPreset !== preset) {
    db.update(schema.projects).set({ workflowPreset: preset }).where(eq(schema.projects.id, projectId)).run()
    logWrite(projectId, who, before, `set the project's workflow to ${escapeMarkdown(labelOf(w, preset))}`)
  }
  return workflowOverview(projectId)
}

function writeTweaks(projectId: number, tweaks: Record<string, unknown>) {
  db.update(schema.projects)
    .set({ workflowTweaks: Object.keys(tweaks).length ? (tweaks as ProjectTweaks) : null })
    .where(eq(schema.projects.id, projectId))
    .run()
}

function writeCustoms(projectId: number, customs: readonly CustomWorkflow[]) {
  db.update(schema.projects)
    .set({ workflowCustom: customs.length ? [...customs] : null })
    .where(eq(schema.projects.id, projectId))
    .run()
}

/**
 * The saved tweaks as stored, for a write that changes one level: every other level's entry is kept as it is, even one
 * the project's levels no longer read (a principal change can leave a tweak broken until it is read back), so a change
 * to one level does not erase another's. Standard's own entry also takes the principal kind's retired entry away, since
 * Standard reads it as its own; another retired kind's entry is kept as stored, as a reset of Standard keeps it.
 */
function storedTweaks(projectId: number, level: WorkflowPresetId): Record<string, unknown> {
  const out = rawTweaksOf(projectId)
  const retired = retiredKeyOf(projectId, level)
  if (retired !== undefined) delete out[retired]
  return out
}

/** The saved tweaks as they are stored, every entry kept: a copy the caller may change. */
function rawTweaksOf(projectId: number): Record<string, unknown> {
  const raw = projectRow(projectId).workflowTweaks
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw)
    ? { ...(raw as Record<string, unknown>) }
    : {}
}

/**
 * The retired kind whose stored entry Standard reads as its own when it has none: the principal kind, when that kind is
 * one without git (`readProjectTweaks`). Undefined for any other level, and for a software principal.
 */
function retiredKeyOf(projectId: number, id: WorkflowPresetId): RetiredKindPresetId | undefined {
  if (id !== DEFAULT_WORKFLOW_PRESET) return undefined
  const row = projectRow(projectId)
  const principal = principalOf(row.kinds, row.principalKind)
  return principal === 'software' ? undefined : principal
}

/**
 * The stored entry of `retiredKeyOf`, as stored. storedTweaks takes it away, so a write for Standard reads it here: its
 * settings of the steps the level does not show are not in the tweak the level reads.
 */
function retiredEntryOf(projectId: number, id: WorkflowPresetId): PresetTweak | undefined {
  const key = retiredKeyOf(projectId, id)
  const raw = projectRow(projectId).workflowTweaks
  if (key === undefined || typeof raw !== 'object' || raw === null) return undefined
  return (raw as Record<string, PresetTweak | undefined>)[key]
}

/**
 * The project's own workflows as they are stored, each entry as it was written. A write that changes one of them writes
 * the others back as they are: read for the principal kind they are normalised, and a principal round trip would then
 * lose what the read drops (a software-only tweak while the principal is not software).
 */
const rawCustomsOf = (projectId: number): CustomWorkflow[] => [
  ...((projectRow(projectId).workflowCustom ?? []) as CustomWorkflow[]),
]

/** The project's own workflows as stored, read for its principal kind. */
const storedCustomsOf = (projectId: number) => {
  const row = projectRow(projectId)
  return readCustomWorkflows(row.workflowCustom, principalOf(row.kinds, row.principalKind))
}

const note = (projectId: number, actor: string, text: string) =>
  logActivity({ projectId, actor, kind: 'project', text, refType: 'project', refId: projectId })

/**
 * The line a write leaves: the human's as it always was (an activity line), an orchestrator's as a change kept
 * with the snapshot before it (workflowHistory.ts), pending in the human's Needs you.
 */
function logWrite(projectId: number, who: Changer, before: string, text: string) {
  if (who.role === 'human') note(projectId, who.name, text)
  else recordWorkflowWrite({ projectId, ticketId: null }, before, who, text)
}

/**
 * The stored settings (a step's, or a node's agent) of the nodes a save does not show: a node is shown when its step is
 * in `shown` (a review phase's node is its step's: `review.hunt-a` is the review's). They are kept as stored.
 */
function unshown<V>(stored: Record<string, V> | undefined, shown: ReadonlySet<string>): Record<string, V> {
  return Object.fromEntries(Object.entries(stored ?? {}).filter(([node]) => !shown.has(node.split('.')[0]!)))
}

/**
 * Replaces one workflow's saved tweaks with `input` (no merge with what was saved; the others are untouched).
 * A body the rules refuse is a 400 with the first problem's words and nothing is saved: a Team agent picked
 * for a node must be one of the project's, though a pick already saved for the node whose agent has since
 * left the Team may be sent back as it is. What equals the preset's defaults is not kept, except a Team agent pick
 * (even one named like its role: the picker's Default sends no pick for the node): a body that changes nothing
 * resets a preset. A custom workflow's `order` is its step list: a step left out of it is removed, a
 * kind it did not have is added, and a locked step cannot go; a body with no `order` keeps the stored one.
 */
export function saveTweaks(projectId: number, requested: string, input: unknown, who: Changer) {
  assertMayChangeWorkflow(who)
  const before = snapshotOf({ projectId, ticketId: null })
  // A retired kind id is stored as Standard.
  const id = presetIdAsRead(requested) as string
  const w = projectWorkflow(projectId)
  const team = teamNames(projectId)
  const custom = w.customs.find((c) => c.id === id)
  if (!custom && !known(w.valid, id)) throw unknownWorkflow('workflow', w)
  if (!custom && who.role !== 'human' && isWorkflowPreset(id))
    throw new HttpError(
      403,
      'only the human changes the steps of a preset: copy it with create_workflow instead',
    )
  if (custom) {
    const source = customSource(custom, w.principal, w.software)
    const checked = validateTweaks(source, input, {
      team,
      stored: custom.tweak.agents,
      order: custom.tweak.order,
    })
    if (!checked.ok) throw new HttpError(400, checked.error)
    // A project with no software kind has no git side, so its own workflow takes no git step, and none of the software
    // cycle's steps (spec, review, tests: a level takes none of them either). A base with no review takes no spec or review.
    const refused = (checked.tweak.order ?? []).find(
      (step) => !customMayHaveStep(step, source.base.steps, w.software),
    )
    if (refused)
      throw new HttpError(
        400,
        GIT_STEP_IDS.includes(refused)
          ? `order: "${refused}" is a git step: the project has no software kind, so it has no git side`
          : !w.software
            ? `order: "${refused}" is a software step: the project has no software kind`
            : `order: "${refused}" is a software step: ${source.base.label} has no review`,
      )
    // The page sends back only what it shows: the order it was served, which lacks the steps a project with no software
    // kind is not served. What it does not show keeps its stored settings. The page's order is the one served, so an
    // unchanged order is not a new one: the stored order is kept as it is, git steps and all.
    const storedTweak = rawCustomsOf(projectId).find((c) => c.id === id)?.tweak
    const stored = storedTweak?.order
    const unchanged = JSON.stringify(checked.tweak.order) === JSON.stringify(custom.tweak.order)
    const shown = new Set<string>(custom.tweak.order ?? [])
    const normalized = normalizeTweaks(source, {
      ...checked.tweak,
      ...(unchanged && stored && { order: stored }),
    })!
    // normalizeTweaks keeps only the steps, agents and rounds the order it is given has, so what the save does not show
    // is put back after it, as a level's is: a save that changes the order keeps the stored settings of the hidden nodes.
    const hiddenSteps = unshown(storedTweak?.steps, shown)
    const hiddenAgents = unshown(storedTweak?.agents, shown)
    const tweak: PresetTweak = {
      ...normalized,
      ...(Object.keys(hiddenSteps).length > 0 && { steps: { ...hiddenSteps, ...normalized.steps } }),
      ...(Object.keys(hiddenAgents).length > 0 && { agents: { ...hiddenAgents, ...normalized.agents } }),
      ...(!shown.has('review') && storedTweak?.rounds && { rounds: storedTweak.rounds }),
    }
    writeCustoms(
      projectId,
      rawCustomsOf(projectId).map((c) => (c.id === id ? { ...c, tweak } : c)),
    )
    logWrite(projectId, who, before, `changed the ${escapeMarkdown(custom.name)} workflow`)
    return workflowOverview(projectId)
  }
  if (!isWorkflowPreset(id)) throw unknownWorkflow('preset', w)
  const source = levelOf(w, id)
  const tweaks = storedTweaks(projectId, id)
  const checked = validateTweaks(source, input, { team, stored: w.tweaks[id]?.agents })
  if (!checked.ok) throw new HttpError(400, checked.error)
  const kept = normalizeTweaks(source, checked.tweak)
  // The page sends back only the level's steps as it shows them: a step or node the level has no more (its principal
  // changed) keeps its stored settings, so a save does not erase what a later principal would read again.
  const shown = new Set<string>(levelSource(w.kinds, w.principalKind, id).steps)
  const stored = tweaks[id] as PresetTweak | undefined
  // The entry Standard reads when it has none of its own is the one the save would otherwise erase with the retired kind's
  // entries, so its hidden settings are kept from it as they are kept from Standard's own.
  const readEntry = stored ?? retiredEntryOf(projectId, id)
  const hiddenSteps = unshown(readEntry?.steps, shown)
  const hiddenAgents = unshown(readEntry?.agents, shown)
  // A save that sends no order keeps the order in force: the stored one, or the one a retired kind's entry reads as
  // Standard's (a project whose principal is that kind), which the save would otherwise erase.
  const keptOrder = stored?.order ?? w.tweaks[id]?.order
  const merged: PresetTweak = {
    ...kept,
    ...(checked.tweak.order === undefined && keptOrder && { order: keptOrder }),
    ...(Object.keys(hiddenSteps).length > 0 && { steps: { ...hiddenSteps, ...kept?.steps } }),
    ...(Object.keys(hiddenAgents).length > 0 && { agents: { ...hiddenAgents, ...kept?.agents } }),
    ...(!shown.has('review') && stored?.rounds && { rounds: stored.rounds }),
  }
  if (Object.keys(merged).length) tweaks[id] = merged
  else delete tweaks[id]
  writeTweaks(projectId, tweaks)
  logWrite(projectId, who, before, `changed the ${escapeMarkdown(WORKFLOW_PRESET_DEFS[id].label)} workflow`)
  return workflowOverview(projectId)
}

/**
 * Takes one workflow back to where it started: a preset to what ships (its saved tweaks removed; a preset with
 * none is left as it is), a custom workflow to the state it was created in, name and all.
 */
export function resetTweaks(projectId: number, requested: string, who: Changer) {
  // Reset stays the human's: an orchestrator changes a workflow's steps, not its way back to what it was made as.
  if (who.role !== 'human') throw new HttpError(403, "only the human resets a project's workflow")
  const id = presetIdAsRead(requested) as string
  const w = projectWorkflow(projectId)
  const custom = w.customs.find((c) => c.id === id)
  if (custom) {
    writeCustoms(
      projectId,
      rawCustomsOf(projectId).map((c) => (c.id === id ? { ...c, tweak: structuredClone(c.seed) } : c)),
    )
    note(projectId, who.name, `reset the ${escapeMarkdown(custom.name)} workflow`)
    return workflowOverview(projectId)
  }
  if (!isWorkflowPreset(id)) throw unknownWorkflow('preset', w)
  // Every other entry is written back as it is stored, a retired kind's included: storedTweaks would take those away for
  // Standard, and a reset clears only this level's entry.
  const tweaks = rawTweaksOf(projectId)
  const retired = retiredKeyOf(projectId, id)
  // The stored tweak goes whole, the settings of the steps this kind does not show included, and the retired kind's entry
  // Standard reads as its own too: a reset that left them would bring them back when a kind that has those steps is added again.
  if (w.tweaks[id] || tweaks[id] !== undefined || retiredEntryOf(projectId, id) !== undefined) {
    delete tweaks[id]
    if (retired !== undefined) delete tweaks[retired]
    writeTweaks(projectId, tweaks)
    note(projectId, who.name, `reset the ${escapeMarkdown(WORKFLOW_PRESET_DEFS[id].label)} workflow`)
  }
  return workflowOverview(projectId)
}

// --- the project's own workflows ---

const newCustomId = () => `${CUSTOM_ID_PREFIX}${randomUUID().replace(/-/g, '').slice(0, 10)}`

/**
 * Duplicates a workflow of the project (a level with the project's tweaks on it, or another of its own workflows:
 * whatever the page shows) into a new one named `input.name`; `input.from` is the id of the source. The copy descends
 * from the same level of the project's kind, so it keeps its review, and is changed on its own from here. Its id is new
 * and never used again. A copy is seeded with the order the project serves for its source.
 */
export function createCustom(projectId: number, input: unknown, who: Changer) {
  assertMayChangeWorkflow(who)
  const before = snapshotOf({ projectId, ticketId: null })
  const body = (typeof input === 'object' && input !== null ? input : {}) as {
    name?: unknown
    from?: unknown
  }
  const w = projectWorkflow(projectId)
  const name = customNameProblem(body.name, w.customs)
  if (!name.ok) throw new HttpError(400, name.error)
  // A copy starts from a workflow the project offers (or one of its own), as the page shows it.
  const fromId = presetIdAsRead(body.from) as string
  const from = known(w.valid, fromId) ? findWorkflow(w, fromId) : null
  if (!from) throw unknownWorkflow('from', w)
  const resolved = resolveWorkflow(from.source, from.tweak, null, teamNames(projectId), w.tweaks.holders)
  // The copy is seeded with the order served for its source, and the level it descends from is the source's own.
  const base = resolved.base
  const id = newCustomId()
  // A copy has its source's review: a level's has no merge check, a custom workflow's is as stored.
  const made = {
    id,
    name: name.name,
    base,
    ...((!from.custom || from.custom.mergeCheck === false) && { mergeCheck: false as const }),
  }
  const source = customSource(made, w.principal, w.software)
  const tweak = normalizeTweaks(source, { ...resolved.tweak, order: resolved.order })!
  const custom: CustomWorkflow = {
    ...made,
    tweak,
    seed: structuredClone(tweak),
  }
  writeCustoms(projectId, [...rawCustomsOf(projectId), custom])
  logWrite(
    projectId,
    who,
    before,
    `made the workflow ${escapeMarkdown(custom.name)} from ${escapeMarkdown(resolved.label)}`,
  )
  return { ...workflowOverview(projectId), created: id }
}

/** Renames one of the project's own workflows; a preset cannot be renamed. */
export function renameCustom(projectId: number, id: string, input: unknown, who: Changer) {
  assertMayChangeWorkflow(who)
  const before = snapshotOf({ projectId, ticketId: null })
  // A stored custom workflow is renamed whatever the project's kinds now are: its owner can always clean it up.
  const stored = storedCustomsOf(projectId)
  const custom = stored.find((c) => c.id === id)
  if (!custom) {
    if (isWorkflowPreset(id)) throw new HttpError(400, `${id} is one of the presets: it cannot be renamed`)
    throw notFound('workflow')
  }
  const body = (typeof input === 'object' && input !== null ? input : {}) as { name?: unknown }
  const name = customNameProblem(
    body.name,
    stored.filter((c) => c.id !== id),
  )
  if (!name.ok) throw new HttpError(400, name.error)
  if (name.name !== custom.name) {
    writeCustoms(
      projectId,
      rawCustomsOf(projectId).map((c) => (c.id === id ? { ...c, name: name.name } : c)),
    )
    logWrite(
      projectId,
      who,
      before,
      `renamed the workflow ${escapeMarkdown(custom.name)} to ${escapeMarkdown(name.name)}`,
    )
  }
  return workflowOverview(projectId)
}

/**
 * A stored tweak as an edit of a custom workflow starts from it, for the order the edit gives: the rounds go with the
 * review and the settings and Team agents with the steps and phases the order leaves out, as the page's remove does, so
 * a body that takes a step out is not refused for values nobody sent. With no order given, the tweak as it is.
 */
function tweakKeptBy(tweak: PresetTweak | undefined, order: unknown): PresetTweak {
  if (!Array.isArray(order)) return { ...tweak }
  const named = (node: string) => order.includes(node.split('.')[0])
  const kept: PresetTweak = { ...tweak }
  if (!named('review')) delete kept.rounds
  if (kept.steps) kept.steps = Object.fromEntries(Object.entries(kept.steps).filter(([node]) => named(node)))
  if (kept.agents)
    kept.agents = Object.fromEntries(Object.entries(kept.agents).filter(([node]) => named(node)))
  return kept
}

/**
 * Edits one of the project's own workflows in one call, as an orchestrator's edit: a new `name` (renameCustom) and
 * the tweak keys given (order, steps, agents, rounds: saveTweaks, checked as the page checks them). The keys left
 * out keep what they are now, so a call that names one key changes only that. A preset cannot be edited this way.
 */
export function editCustom(projectId: number, id: string, input: unknown, who: Changer) {
  assertMayChangeWorkflow(who)
  const body = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>
  const { name, ...given } = body
  const keys = Object.fromEntries(Object.entries(given).filter(([, value]) => value !== undefined))
  // One call, one answer: a rename and a tweak that the rules refuse are saved together or not at all.
  return db.transaction(() => {
    let overview = workflowOverview(projectId)
    if (name !== undefined) overview = renameCustom(projectId, id, { name }, who)
    if (Object.keys(keys).length) {
      const custom = projectWorkflow(projectId).customs.find((c) => c.id === id)
      if (!custom && isWorkflowPreset(id))
        throw new HttpError(403, 'only the human changes the steps of a preset')
      overview = saveTweaks(projectId, id, { ...tweakKeptBy(custom?.tweak, keys.order), ...keys }, who)
    }
    return overview
  })
}

/**
 * Deletes one of the project's own workflows; a preset cannot be deleted. The project and the tickets that
 * named it are left as they are and follow the project's default when read (Standard for the project's own
 * pick, the project's workflow for a ticket's), which the Workflow page and the ticket say.
 */
export function deleteCustom(projectId: number, id: string, who: Changer) {
  assertMayChangeWorkflow(who)
  const before = snapshotOf({ projectId, ticketId: null })
  // A stored custom workflow is deleted whatever the project's kinds now are: its owner can always clean it up.
  const stored = storedCustomsOf(projectId)
  const custom = stored.find((c) => c.id === id)
  if (!custom) {
    if (isWorkflowPreset(id)) throw new HttpError(400, `${id} is one of the presets: it cannot be deleted`)
    throw notFound('workflow')
  }
  writeCustoms(
    projectId,
    rawCustomsOf(projectId).filter((c) => c.id !== id),
  )
  logWrite(projectId, who, before, `deleted the workflow ${escapeMarkdown(custom.name)}`)
  return workflowOverview(projectId)
}

/**
 * A ticket's workflow id checked before it is saved: null (follow the project's), a preset, or one of the
 * ticket's own project's workflows; anything else is a 400 naming the valid ids.
 */
export function assertWorkflowId(projectId: number, id: string | null | undefined): string | null {
  if (id === null || id === undefined) return null
  const w = projectWorkflow(projectId)
  // A retired kind id is stored as Standard: the id the ticket keeps is the one returned.
  const stored = presetIdAsRead(id) as string
  if (!known(w.valid, stored)) throw unknownWorkflow('workflowPreset', w)
  return stored
}

/**
 * The workflow a ticket's agent follows: the ticket's own when it names one of the project's (`source: ticket`),
 * else the project's active one (`source: project`; a ticket naming a deleted workflow lands here, `fellBack`
 * says which), with that workflow's saved tweaks, resolved for the ticket's complexity; `text` is what the agent
 * reads. With no ticket, the project's workflow for no complexity (the rounds table). A ticket of another
 * project is refused.
 *
 * Without a ticket, `view` picks the workflow and the complexity to show (the Workflow page reads its
 * "What agents read" panel this way): the text is what a ticket of that complexity reads, which for a
 * workflow other than the project's is a ticket that names it (`source: ticket`).
 */
export function effectiveWorkflow(
  projectId: number,
  ticketId?: number | null,
  view: { preset?: string | null; complexity?: string | null } = {},
) {
  const w = projectWorkflow(projectId)
  let id = w.active
  let source: WorkflowSource = 'project'
  let tag: string | null = null
  let complexity: Complexity | null = null
  let fellBack: { id: string; of: 'project' | 'ticket' } | null = w.fellBack
    ? { id: w.fellBack.id, of: 'project' }
    : null
  if (ticketId != null) {
    if (view.preset || view.complexity)
      throw new HttpError(
        400,
        'ticketId: the ticket has its own preset and complexity; give no preset or complexity with it',
      )
    const ticket = db.select().from(schema.tickets).where(eq(schema.tickets.id, ticketId)).get()
    if (!ticket) throw notFound('ticket')
    if (ticket.projectId !== projectId)
      throw new HttpError(403, `#${ticketId} is not a ticket of this project`)
    complexity = ticket.complexity
    const pick = pickWorkflow({
      own: presetIdAsRead(ticket.workflowPreset) as string | null,
      tags: ticket.tags,
      tagMap: w.tags,
      live: (x) => known(w.valid, x),
      project: w.active,
    })
    id = pick.id
    source = pick.source
    tag = pick.tag
    fellBack = pick.fellBack
      ? { id: pick.fellBack, of: 'ticket' }
      : pick.source === 'project' && w.fellBack
        ? { id: w.fellBack.id, of: 'project' }
        : null
  } else {
    if (view.preset) {
      // A retired kind id reads as Standard, as a ticket's pick and the project's workflow read it.
      const asRead = presetIdAsRead(view.preset) as string
      if (!known(w.valid, asRead)) throw unknownWorkflow('preset', w)
      id = asRead
      if (id !== w.active) source = 'own'
    }
    if (view.complexity) {
      if (!(COMPLEXITIES as readonly string[]).includes(view.complexity))
        throw new HttpError(400, `complexity: one of ${COMPLEXITIES.join(', ')}`)
      complexity = view.complexity as Complexity
    }
  }
  const found = findWorkflow(w, id)!
  const workflow = resolveWorkflow(
    found.source,
    found.tweak,
    complexity,
    teamNames(projectId),
    w.tweaks.holders,
  )
  const context = {
    source,
    tag,
    projectPreset: w.active,
    projectLabel: labelOf(w, w.active),
    ticketId: ticketId ?? null,
    chart: ticketId == null ? null : chartForWorkflow(ticketId),
  }
  return { ...workflow, ...context, fellBack, text: renderWorkflowText(workflow, context) }
}

/** What the rest of the board checks a ticket's review against (`runReports.missingReviewPhases`). */
export function ticketWorkflow(ticket: {
  id: number
  projectId: number
  complexity: Complexity
  /** The ticket's tags, in its own order: the first the tag map names picks the workflow when it names none of its own. */
  tags?: readonly string[]
}): ResolvedWorkflow {
  const w = projectWorkflow(ticket.projectId)
  const own = presetIdAsRead(
    db
      .select({ workflowPreset: schema.tickets.workflowPreset })
      .from(schema.tickets)
      .where(eq(schema.tickets.id, ticket.id))
      .get()?.workflowPreset,
  ) as string | null | undefined
  // The same rule as `effectiveWorkflow`: own, else the first tag the map names, else the project's.
  const pick = pickWorkflow({
    own,
    tags: ticket.tags ?? [],
    tagMap: w.tags,
    live: (x) => known(w.valid, x),
    project: w.active,
  })
  const found = findWorkflow(w, pick.id)!
  return resolveWorkflow(
    found.source,
    found.tweak,
    ticket.complexity,
    teamNames(ticket.projectId),
    w.tweaks.holders,
  )
}

// --- the text an agent follows ---

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

const effortWords = (step: ResolvedStep) => {
  if (step.effort === null) return ''
  if (step.effortLevel) return `, effort ${step.effortLevel}`
  return ', effort auto (low for a low ticket, medium for mid and high, high for max)'
}

/**
 * Who runs a node, as the text names it: the Team agent (or the built-in role the Team lacks), the role when
 * the two differ, and a stored pick the Team no longer has.
 */
function teamWords(ref: TeamAgentRef, role: string): string {
  const kind = ref.source === 'default' ? 'built-in' : 'Team agent'
  const roleNote = ref.name.toLowerCase() === role ? '' : ` (role \`${role}\`)`
  const missing = ref.missing ? ` [picked \`${ref.picked}\` is not in the Team]` : ''
  return `${kind} \`${ref.name}\`${roleNote}${missing}`
}

const agentWords = (step: ResolvedStep) =>
  step.agent === 'runner'
    ? 'agent /feature-review'
    : step.teamAgent === null
      ? 'you'
      : teamWords(step.teamAgent, step.agent)

/** How the ticket agent briefs the agent of a step, and what it names it as: one paragraph under the step's heading. */
function agentLine(step: ResolvedStep, flow: FlowState): string | null {
  const ref = step.teamAgent
  if (!ref) return null
  const role = step.agent
  // The role is also the agent's name when the two match: "never by" is only said of a name that differs.
  const same = ref.name.toLowerCase() === role
  const named = `Name its span, its run report and its \`agentName\` by the role \`${role}\`${same ? " (which is also the agent's name)" : `, never by \`${ref.name}\``}: the board counts this step's runs by role.`
  const posts =
    ref.source === 'default'
      ? 'It is no Team agent, so post its work with `progress: true` and no `as`.'
      : `Post its work \`as: ${ref.name}\` (\`progress: true\`).`
  // One rule for every pass: it is posted `as` the agent that ran it. A step's Agent line speaks for this
  // step's own run only; a pass another node's agent runs says so here, so no line posts it as this agent.
  const others: string[] = []
  if (step.id === 'build' && flow.review)
    others.push(
      "a fix pass (after a review round or after an intent return) is run and posted by the agent the review's `Between rounds` line names, not by this one",
    )
  if (step.id === 'intent' && flow.roundIntent)
    others.push(
      "the review's round-end intent check is run and posted by the agent the review's `intent` phase line names, not by this one",
    )
  const scope = others.length
    ? ` That is this step's own run: ${others.join('; ')} (with no \`as\` when that line names a built-in agent).`
    : ''
  return `Agent: ${agentSource(ref, role)} ${named} ${posts}${scope}`
}

/** Where a node's agent comes from and what to brief it with: the Team agent's instructions, or the built-in role's. */
function agentSource(ref: TeamAgentRef, role: string): string {
  const brief =
    role === 'intent'
      ? `brief its subagent with the instructions of \`${ref.name}\` (\`get_project\` -> \`agents\`) and, besides them, only what the intent step lists: the human's own words and the result.`
      : `brief its subagent with the instructions of \`${ref.name}\` (\`get_project\` -> \`agents\`), the project's \`instructions\` and the ticket's context.`
  const gone = ref.missing
    ? ` The workflow names \`${ref.picked}\` for it, but the project's Team has no agent of that name (deleted or renamed), so it runs as if none were picked.`
    : ''
  if (ref.source === 'picked') return `a Team agent picked for this step on the Workflow page: ${brief}`
  if (ref.source === 'role' && ref.holder)
    return `the Team agent that holds its role under this name (renamed from the role): ${brief}${gone}`
  if (ref.source === 'role') return `the Team agent named like its role: ${brief}${gone}`
  return `the Team has no agent named \`${role}\`, so this runs as the built-in \`${role}\` role: brief its subagent as that role (the review bundle's agent file for it where there is one, else this step's procedure), with ${role === 'intent' ? 'only what the intent step lists' : "the project's `instructions` and the ticket's context"}.${gone} The human can add the role to the Team or pick another Team agent for it on the Workflow page.`
}

const lockWords = (step: ResolvedStep) =>
  step.lock === 'always' ? ' [locked]' : step.lock === 'above-low' ? ' [locked above low]' : ''

function subLines(list: readonly ResolvedSubStep[], depth: number): string[] {
  return list.flatMap((s) => {
    const peers = list
      .filter((o) => o !== s && o.parallel && o.parallel === s.parallel)
      .map((o) => o.number ?? o.id)
    const who = s.teamAgent
      ? teamWords(s.teamAgent, s.agent)
      : s.agent === 'runner'
        ? 'a separate /feature-review run'
        : 'you'
    const parallel = peers.length ? ` (in parallel with ${peers.join(', ')})` : ''
    return [
      `${'  '.repeat(depth)}- ${s.number ? `${s.number} ` : ''}${s.label} - ${who}${parallel}`,
      ...subLines(s.children, depth + 1),
    ]
  })
}

function reviewLines(step: ResolvedStep): string[] {
  const review = step.review!
  const rounds =
    review.rounds === null
      ? `rounds by complexity: low ${review.roundsByComplexity.low}, mid ${review.roundsByComplexity.mid}, high ${review.roundsByComplexity.high}, max ${review.roundsByComplexity.max}`
      : `rounds: ${review.rounds}`
  const effort = step.effortLevel ?? '<the effort above>'
  // Rounds after the first drop the spec, and a delta round is narrower still: each has its own arguments, given when
  // the ticket can have such a round.
  const shaped = review.rounds !== 1 && review.runs.some((r) => r.delta || r.later.phasesArg !== r.phasesArg)
  const lines = [
    `   ${rounds}. Each round runs these phases, none skipped:`,
    ...subLines(review.phases, 1).map((l) => `   ${l}`),
    ...(shaped
      ? [
          `   That is round 1. A full round after the first runs them without the spec (round 1 wrote it once)${review.perDeltaRound ? ', and a delta round runs only the phases its line below gives' : ''}: the review step's "Rounds after the first" says which a round is.`,
        ]
      : []),
    `   Between rounds: ${review.between.map((b) => `${b.label.toLowerCase()} (${b.teamAgent ? teamWords(b.teamAgent, b.agent) : 'you'})`).join(' -> ')} -> the next round; after the last one, the fix check instead.`,
    `   Survives when: ${review.survival}.`,
    "   Each phase above runs the agent its line names, briefed with that agent's Team instructions (`get_project` -> `agents`), the project's `instructions` and the ticket's context; a built-in agent is a role the Team has no agent for, briefed as the review skill briefs a phase with no agent of its own. A phase's span, run report and `agentName` carry its role (its token in `phases=`, `hunt` for every hunt and the reviewer; `intent`), never the Team agent's name, so the board still counts every phase of the round.",
  ]
  const args = (a: { phasesArg: string; agentsArg: string }, extra = '') =>
    `phases=${a.phasesArg} agents=${a.agentsArg} effort=${effort} round=<n>${extra}`
  if (review.runs.length === 1) {
    const run = review.runs[0]!
    if (!shaped) lines.push(`   Pass to /feature-review: ${args(run)}.`)
    else {
      lines.push(`   Pass to /feature-review in round 1: ${args(run)}.`)
      lines.push(`   In a full round after the first: ${args(run.later)}.`)
      if (run.delta) lines.push(`   In a delta round: ${args(run.delta, ' delta')}.`)
    }
  } else {
    lines.push(
      '   Run /feature-review once for each of these, as separate runs under their own agent names, neither shown the other:',
    )
    for (const run of review.runs) {
      const head = `   - ${run.label} (agent suffix \`${run.agentSuffix}\`)`
      if (!shaped) lines.push(`${head}: ${args(run)}.`)
      else {
        lines.push(
          `${head}: in round 1 ${args(run)}; in a full round after the first ${args(run.later)}${run.delta ? `; in a delta round ${args(run.delta, ' delta')}` : ''}.`,
        )
      }
    }
  }
  return lines
}

/**
 * The human rounds a workflow with no review states: its count per complexity, and none for a workflow with no rounds
 * (Content has none).
 */
function humanRoundsBudget(workflow: ResolvedWorkflow): string {
  if (
    workflow.kind === 'software' ||
    !workflow.steps.some((s) => s.id === 'rounds') ||
    !Object.values(workflow.rounds).some((n) => n > 0)
  )
    return 'Review: none.'
  const count = workflow.complexity
    ? `up to ${plural(workflow.rounds[workflow.complexity], 'round')} for this ticket`
    : COMPLEXITIES.map((c) => `${c} ${workflow.rounds[c]}`).join(', ')
  return `Human rounds: ${count}. The human's first answer is always taken; a round past the count is still answered.`
}

/**
 * The rules that hold in every step of every workflow, said once, above the steps. The ones on tests and speed are for
 * work with code: a workflow with no git side (Content, a kind without git) has only the time limit.
 */
function workRules(workflow: ResolvedWorkflow): string[] {
  const code = workflow.flow.git || (workflow.kind === 'software' && workflow.base !== 'content')
  return [
    'In every step:',
    '- **Time.** When the work on the ticket passes 4 hours, say on it where the time went and what is left, then drop whatever is not needed to finish.',
    ...(code
      ? [
          '- **Tests.** Run a test once per finished step, not after each edit, and never again on code that has not changed since it passed.',
          "- **Failing tests.** One your change did not cause is never a question and never blocks the ticket. Find out why it fails and prove it is not yours (it fails on the base branch too, or in another branch's run). Then fix it in this ticket when the fix is small, or run it again once when it is a clear one-off. If it stays, name it in the summary with its cause. Never weaken or skip a test.",
          "- **Speed.** Measure it only when speed is the ticket's subject or something is visibly slow: once before, once after.",
        ]
      : []),
  ]
}

/**
 * What the ticket's decision chart asks of the agent, above the steps. Nothing on a ticket without one: it is worked as
 * it always was.
 */
function chartRules(chart: WorkflowChart | null): string[] {
  if (!chart) return []
  if (chart.held)
    return [
      '## Before anything else: the decision chart waits for the person',
      '',
      `A person has not approved the decision chart of #${chart.ticketId} yet, so nothing real is built: the board refuses the start of the build. Run no step after Read and claim. ${chart.draftOwed ? 'Its UI draft is still to be made: `start_ui_draft`, do the steps it answers, report it. Then ' : ''}${chart.draftOwed ? 'move' : 'Move'} the ticket to blocked and end your turn. Do not ask the person: the chart is in their Needs you. Once it is approved the board says so on the ticket, and you go on with Build.`,
      '',
    ]
  return [
    `## The decision chart${chart.approved ? ', approved by the person' : ''}`,
    '',
    chart.lines,
    '',
    chart.approved
      ? `The result is checked against this chart: every step in it works, and it goes with every brief as the person's own words. Ask nothing it answers.${chart.draft ? ' Build on the same branch, from the UI draft the person approved with it: keep its look and behaviour, take out its made-up data.' : ''}`
      : 'It is not approved as it stands, and this ticket is already being built: go on with what it leaves unchanged (`get_chart`: sinceApproval says what changed), and leave the changed part until the person approves it.',
    '',
  ]
}

/**
 * The workflow as the markdown an agent follows: the numbered steps in order (each with who runs it, its
 * Team agent and effort, what it does, the hand-off to pass on and how it runs), the steps this ticket skips
 * with the reason, and the review's phases per round with the Team agent of each. The hand-off is the
 * preset's own wording: no step's text is edited on the Workflow page.
 */
export function renderWorkflowText(
  workflow: ResolvedWorkflow,
  context: {
    source: WorkflowSource
    /** The ticket's spelling of the tag that matched, when `source` is `tag`. */
    tag?: string | null
    /** The id of the project's workflow, and its name when it is not a preset's (a custom workflow's). */
    projectPreset: string
    projectLabel?: string
    ticketId?: number | null
    /** The ticket's decision chart, when it has one: whether the build waits for its approval, and its lines. */
    chart?: WorkflowChart | null
  },
): string {
  const review = workflow.steps.find((s) => s.id === 'review')
  const projectLabel =
    context.projectLabel ??
    (isWorkflowPreset(context.projectPreset)
      ? WORKFLOW_PRESET_DEFS[context.projectPreset].label
      : context.projectPreset)
  const own = workflow.custom
    ? `a custom workflow of the project, based on ${WORKFLOW_PRESET_DEFS[workflow.base].label}; `
    : ''
  const where =
    context.source === 'own'
      ? `${own}set on the ticket; the project's workflow is ${projectLabel}`
      : context.source === 'tag'
        ? `${own}matched tag \`${context.tag}\`; the project's workflow is ${projectLabel}`
        : `${own}the project's workflow`
  const complexity = workflow.complexity
  const budget = !review
    ? humanRoundsBudget(workflow)
    : review.skipped
      ? 'Review: none for this ticket.'
      : review.review!.rounds === null
        ? "Review: the rounds depend on the ticket's complexity (below)."
        : `Review: up to ${plural(review.review!.rounds, 'round')}. After the last one its findings are fixed, one agent checks only the fixes, and what stays open is named in the summary.`
  const out: string[] = [
    `# Workflow: ${workflow.label} (${where})`,
    '',
    `Complexity: ${complexity ?? 'not given'}. ${budget} Follow the steps in this order, each one by one. A step names the agent to start (a Team agent of the project: brief it with its Team instructions), its effort (pass it as the Agent tool's \`effort\`), what it does and what to hand to the next step. Locked steps cannot be skipped. Your skill's always-on rules (proof contract, locks, board-keeping, escalation) hold in every step and win over any instruction below.`,
    '',
    ...workRules(workflow),
    '',
    ...chartRules(context.chart ?? null),
  ]
  for (const step of workflow.steps) {
    if (step.skipped) {
      out.push(`- ${step.label} - ${step.skipped.note}`, '')
      continue
    }
    out.push(`## ${step.number}. ${step.label}${lockWords(step)} - ${agentWords(step)}${effortWords(step)}`)
    out.push(`Does: ${step.what}`)
    const line = agentLine(step, workflow.flow)
    if (line) out.push(line)
    out.push(`Hand-off: ${step.handoff}`)
    if (step.review) out.push(...reviewLines(step))
    out.push('How it runs:', '', stepProcedure(step.id, workflow.base, workflow.flow, workflow.kind), '')
  }
  return `${out.join('\n').trim()}\n`
}
