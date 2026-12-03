import { KINDS, type Kind, principalOf, secondaryKinds } from './kinds'
import {
  KIND_WORKFLOW_PRESETS,
  WORKFLOW_PRESET_DEFS,
  type WorkflowPresetId,
  type WorkflowStepId,
} from './workflow'

/**
 * The workflows of a project by its kinds (`#/lib/kinds`): which presets the kinds offer, the default preset of each
 * kind, and the steps a project's default workflow runs when it has more than one kind. Pure, like `#/lib/workflow`.
 */

/** The four presets of the software cycle, the order they are offered in. */
export const SOFTWARE_PRESETS: readonly WorkflowPresetId[] = ['light', 'standard', 'thorough', 'maximum']

/**
 * The default preset of each kind: Standard for software, Writing for writing (Content stays the preset it was,
 * offered with software), and each other kind its own.
 */
export const KIND_PRESET: Readonly<Record<Kind, WorkflowPresetId>> = {
  software: 'standard',
  music: 'music',
  art: 'art',
  writing: 'writing',
  video: 'video',
  research: 'research',
  lawyer: 'lawyer',
  accountant: 'accountant',
  cybersecurity: 'cybersecurity',
  life: 'life',
}

/** The presets of the kinds without git: Content and each kind's own default. */
export const NON_SOFTWARE_PRESETS: readonly WorkflowPresetId[] = ['content', ...KIND_WORKFLOW_PRESETS]

/**
 * The presets a project's kinds offer, in order: the software presets and Content when software is one of them, then
 * each other kind's default. A project with no software kind offers only its kinds' presets.
 */
export function offeredPresets(kinds: readonly string[] | null | undefined): WorkflowPresetId[] {
  const list = kinds ?? ['software']
  const out: WorkflowPresetId[] = []
  for (const kind of KINDS) {
    if (!list.includes(kind)) continue
    const ids: WorkflowPresetId[] =
      kind === 'software' ? [...SOFTWARE_PRESETS, 'content'] : [KIND_PRESET[kind]]
    for (const id of ids) if (!out.includes(id)) out.push(id)
  }
  return out
}

/**
 * Places `ids` (those `out` lacks) after `anchor`, in their order; before the summary and the hand-off when `anchor`
 * is not in `out`.
 */
function placeAfter(out: WorkflowStepId[], anchor: WorkflowStepId, ids: readonly WorkflowStepId[]) {
  const fresh = ids.filter((id) => !out.includes(id))
  if (fresh.length === 0) return
  const at = out.indexOf(anchor)
  const trailing = out.findIndex((x) => x === 'summary' || x === 'handoff')
  const pos = at !== -1 ? at + 1 : trailing === -1 ? out.length : trailing
  out.splice(pos, 0, ...fresh)
}

/**
 * Adds to a non-software principal's steps what a software secondary brings: the spec step after the brief (or the
 * claim), the review step after the gate, and the git steps (preview, push, PR, CI) after the rounds, so the changes
 * the human's rounds ask for ship and get CI. Nothing else of the software preset is added.
 */
function addSoftwareSteps(base: readonly WorkflowStepId[]): WorkflowStepId[] {
  const out = [...base]
  placeAfter(out, out.includes('brief') ? 'brief' : 'claim', ['spec'])
  placeAfter(out, 'gate', ['review'])
  placeAfter(out, 'rounds', ['preview', 'push', 'pr', 'ci'])
  return out
}

/**
 * Adds to `base` each step of `source` it lacks, after the nearest step before it in `source` that `base` has (or
 * before the summary, when there is none). Steps added after one anchor keep their order.
 */
function mergeSteps(base: readonly WorkflowStepId[], source: readonly WorkflowStepId[]): WorkflowStepId[] {
  const out = [...base]
  let lastAnchor: string | null = null
  let lastAt = -1
  source.forEach((id, i) => {
    if (out.includes(id)) return
    let anchor: WorkflowStepId | null = null
    for (let j = i - 1; j >= 0 && anchor === null; j--) if (out.includes(source[j]!)) anchor = source[j]!
    const key = anchor ?? ''
    let at: number
    if (key === lastAnchor) at = lastAt + 1
    else if (anchor !== null) at = out.indexOf(anchor) + 1
    else {
      const trailing = out.findIndex((x) => x === 'summary' || x === 'handoff')
      at = trailing === -1 ? out.length : trailing
    }
    out.splice(at, 0, id)
    lastAnchor = key
    lastAt = at
  })
  return out
}

/**
 * The steps a project's default workflow runs (`#/lib/kinds` for the kinds): its principal kind's preset, with each
 * secondary kind's steps it lacks added in KINDS order. A software principal keeps Standard unchanged, and a
 * non-software secondary of it adds nothing. Software as a secondary adds its spec, review and git steps (see
 * `addSoftwareSteps`).
 */
export function defaultStepsFor(
  kinds: readonly string[] | null | undefined,
  principal: string | null | undefined,
): WorkflowStepId[] {
  const lead = principalOf(kinds, principal)
  const base = WORKFLOW_PRESET_DEFS[KIND_PRESET[lead]].steps
  if (lead === 'software') return [...base]
  let out = [...base]
  for (const kind of secondaryKinds(kinds, lead)) {
    out =
      kind === 'software'
        ? addSoftwareSteps(out)
        : mergeSteps(out, WORKFLOW_PRESET_DEFS[KIND_PRESET[kind]].steps)
  }
  return out
}
