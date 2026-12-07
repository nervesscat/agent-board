import { principalOf, secondaryKinds } from './kinds'
import {
  DEFAULT_WORKFLOW_PRESET,
  levelDef,
  presetSourceWith,
  type WorkflowPresetDef,
  type WorkflowPresetId,
  type WorkflowSource,
  type WorkflowStepId,
} from './workflow'

/**
 * The workflows of a project by its kinds (`#/lib/kinds`): the levels it offers, and the steps each level runs. Pure,
 * like `#/lib/workflow`. A level is the software cycle for a project whose principal kind is software, and that
 * kind's own version of the level otherwise; a secondary kind adds no steps, except a software secondary of a kind
 * without git, which adds the git steps after the human rounds.
 */

/** The four levels every project offers, lightest first. */
export const LEVEL_PRESETS: readonly WorkflowPresetId[] = ['light', 'standard', 'thorough', 'maximum']

/** The git steps a software secondary of a kind without git brings: they follow the human rounds, in this order. */
const GIT_STEPS: readonly WorkflowStepId[] = ['preview', 'push', 'pr', 'ci']

/**
 * The presets a project offers, in order: the four levels, then Content when software is one of its kinds (Content is
 * the software cycle's own, so it is offered only with software). A project with no kinds given is software.
 */
export function offeredPresets(kinds: readonly string[] | null | undefined): WorkflowPresetId[] {
  const list = kinds ?? ['software']
  return list.includes('software') ? [...LEVEL_PRESETS, 'content'] : [...LEVEL_PRESETS]
}

/**
 * The steps a level runs for a project: its principal kind's version of the level, and with a software secondary of a
 * kind without git, the git steps inserted after the human rounds. Content and a software principal take no additions.
 */
export function levelStepsFor(
  kinds: readonly string[] | null | undefined,
  principal: string | null | undefined,
  level: WorkflowPresetId,
): WorkflowStepId[] {
  const lead = principalOf(kinds, principal)
  const base = [...levelDef(lead, level).steps]
  if (lead === 'software' || level === 'content') return base
  if (!secondaryKinds(kinds, lead).includes('software')) return base
  const at = base.indexOf('rounds')
  base.splice(at === -1 ? base.length : at + 1, 0, ...GIT_STEPS.filter((id) => !base.includes(id)))
  return base
}

/** The steps a project's default workflow runs: Standard for its principal kind, with the git steps of a software secondary. */
export function defaultStepsFor(
  kinds: readonly string[] | null | undefined,
  principal: string | null | undefined,
): WorkflowStepId[] {
  return levelStepsFor(kinds, principal, DEFAULT_WORKFLOW_PRESET)
}

/**
 * The source a level of a project is resolved from: the principal kind's definition of the level, with the steps the
 * project gives it (`levelStepsFor`).
 */
export function levelSource(
  kinds: readonly string[] | null | undefined,
  principal: string | null | undefined,
  level: WorkflowPresetId,
): WorkflowSource {
  const lead = principalOf(kinds, principal)
  return presetSourceWith(levelDef(lead, level), levelStepsFor(kinds, principal, level))
}

/** The definition of a level for a project's principal kind, as the Workflow page draws the level's cards. */
export function levelDefFor(
  kinds: readonly string[] | null | undefined,
  principal: string | null | undefined,
  level: WorkflowPresetId,
): WorkflowPresetDef {
  return levelDef(principalOf(kinds, principal), level)
}
