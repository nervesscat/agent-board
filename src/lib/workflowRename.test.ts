import { describe, expect, it } from 'vitest'

import {
  WORKFLOW_PRESET_DEFS,
  WORKFLOW_PRESETS,
  bindableNodes,
  customSource,
  renameTeamAgentInTweaks,
  resolveWorkflow,
  type CustomWorkflow,
  type ProjectTweaks,
  type ResolvedSubStep,
  type TeamAgentRef,
  type WorkflowStepId,
} from './workflow'

const STANDARD = WORKFLOW_PRESET_DEFS.standard.steps

const custom = (
  id: string,
  tweak: CustomWorkflow['tweak'] = { order: [...STANDARD] },
  seed: CustomWorkflow['seed'] = { order: [...STANDARD] },
): CustomWorkflow => ({ id, name: `Mine ${id}`, base: 'standard', tweak, seed })

/** Every workflow of the input: each preset, then each custom workflow, with what its nodes run. */
function workflowsOf(tweaks: ProjectTweaks, customs: CustomWorkflow[], team: string[]) {
  const presets = WORKFLOW_PRESETS.map((id) => ({
    key: id,
    steps: WORKFLOW_PRESET_DEFS[id].steps,
    ref: id,
    resolved: resolveWorkflow(id, tweaks[id], null, team, tweaks.holders),
  }))
  const own = customs.map((c) => ({
    key: c.id,
    steps: c.tweak.order ?? STANDARD,
    ref: customSource(c),
    resolved: resolveWorkflow(customSource(c), c.tweak, null, team, tweaks.holders),
  }))
  return [...presets, ...own]
}

/** The Team agent each node of a resolved workflow runs, by node id (its steps and its review phases). */
function agentsOf(resolved: ReturnType<typeof resolveWorkflow>) {
  const out: Record<string, TeamAgentRef> = {}
  const walk = (list: ResolvedSubStep[]) =>
    list.forEach((s) => {
      if (s.teamAgent) out[s.id] = s.teamAgent
      walk(s.children)
    })
  for (const s of resolved.steps) {
    if (s.teamAgent) out[s.id] = s.teamAgent
    if (s.review) {
      walk(s.review.phases)
      walk(s.review.between)
    }
  }
  return out
}

/** The nodes of a workflow with the role `role`, by node id. */
const nodesWithRole = (
  ref: Parameters<typeof bindableNodes>[0],
  steps: readonly WorkflowStepId[],
  role: string,
) =>
  bindableNodes(ref, steps)
    .filter((n) => n.agent === role)
    .map((n) => n.id)

describe('renaming a default role holder records it on the project', () => {
  const team = ['builder-x']
  const input = { tweaks: {}, customs: [custom('custom-aaaaaaaaaa')] }
  const renamed = renameTeamAgentInTweaks(input, 'builder', 'builder-x')
  const holder = { name: 'builder-x', source: 'role', picked: null, missing: false, holder: true }

  it('records the holder and pins no node: the presets and the custom workflows keep no agent for it', () => {
    expect(renamed.changed).toBe(true)
    expect(renamed.tweaks).toEqual({ holders: { builder: 'builder-x' } })
    expect(renamed.customs).toEqual(input.customs)
  })

  it('runs the build node of every preset and every custom workflow with the new name', () => {
    for (const w of workflowsOf(renamed.tweaks, renamed.customs, team)) {
      const nodes = nodesWithRole(w.ref, w.steps, 'builder')
      expect(nodes).toContain('build')
      for (const id of nodes) expect(agentsOf(w.resolved)[id]).toEqual(holder)
    }
  })

  it('runs a builder step removed and added back after the rename with the new name', () => {
    const THOROUGH = WORKFLOW_PRESET_DEFS.thorough.steps
    const ref = customSource({ id: 'custom-ffffffffff', name: 'Mine', base: 'thorough' })
    const without = resolveWorkflow(
      ref,
      { order: THOROUGH.filter((id) => id !== 'tests') },
      null,
      team,
      renamed.tweaks.holders,
    )
    expect(without.order).not.toContain('tests')
    const readded = resolveWorkflow(ref, { order: [...THOROUGH] }, null, team, renamed.tweaks.holders)
    expect(readded.order).toContain('tests')
    expect(agentsOf(readded).tests).toEqual(holder)
  })

  it('runs the holder for a build node with no pick, which is what a Default pick leaves', () => {
    const resolved = resolveWorkflow('standard', undefined, null, team, renamed.tweaks.holders)
    expect(agentsOf(resolved).build).toEqual(holder)
  })

  it('moves the record when the holder is renamed again', () => {
    const again = renameTeamAgentInTweaks(renamed, 'builder-x', 'builder-y')
    expect(again.tweaks).toEqual({ holders: { builder: 'builder-y' } })
  })

  it('falls back to the built-in default once the holder is deleted', () => {
    const resolved = resolveWorkflow('standard', undefined, null, [], renamed.tweaks.holders)
    expect(agentsOf(resolved).build).toEqual({
      name: 'builder',
      source: 'default',
      picked: null,
      missing: false,
    })
  })
})

describe('renaming an explicit pick', () => {
  const tweaks: ProjectTweaks = {
    standard: { agents: { build: 'acme-dev', spec: 'acme-dev', intent: 'sec-hunter' } },
    thorough: { agents: { build: 'acme-dev' } },
  }
  const customs = [custom('custom-bbbbbbbbbb', { order: [...STANDARD], agents: { build: 'acme-dev' } })]

  it('rewrites the pick in the presets, the custom tweaks and the custom seeds, and keeps the other picks', () => {
    const seeded = [
      custom(
        'custom-cccccccccc',
        { order: [...STANDARD] },
        { order: [...STANDARD], agents: { spec: 'acme-dev' } },
      ),
    ]
    const renamed = renameTeamAgentInTweaks(
      { tweaks, customs: [...customs, ...seeded] },
      'acme-dev',
      'acme-prime',
    )
    expect(renamed.changed).toBe(true)
    expect(renamed.tweaks.standard?.agents).toEqual({
      build: 'acme-prime',
      spec: 'acme-prime',
      intent: 'sec-hunter',
    })
    expect(renamed.tweaks.thorough?.agents).toEqual({ build: 'acme-prime' })
    expect(renamed.customs[0]!.tweak.agents).toEqual({ build: 'acme-prime' })
    expect(renamed.customs[1]!.seed.agents).toEqual({ spec: 'acme-prime' })
  })

  it('matches the old name in any casing, as the Team does', () => {
    const renamed = renameTeamAgentInTweaks({ tweaks, customs }, 'ACME-DEV', 'acme-prime')
    expect(renamed.tweaks.thorough?.agents).toEqual({ build: 'acme-prime' })
  })
})

describe('renaming and renaming back', () => {
  const tweaks: ProjectTweaks = { standard: { agents: { build: 'acme-dev' }, rounds: { mid: 2 } } }
  const customs = [custom('custom-dddddddddd', { order: [...STANDARD], agents: { intent: 'sec-hunter' } })]

  it('ends with no holder record and the saved tweaks exactly as before', () => {
    const out = renameTeamAgentInTweaks({ tweaks, customs }, 'builder', 'builder-x')
    const back = renameTeamAgentInTweaks(out, 'builder-x', 'builder')
    expect(back.changed).toBe(true)
    expect(back.tweaks).toEqual(tweaks)
    expect(back.customs).toEqual(customs)
  })

  it('clears the holder record and writes no preset entry for it', () => {
    const out = renameTeamAgentInTweaks({ tweaks: {}, customs: [] }, 'builder', 'builder-x')
    expect(out.tweaks).toEqual({ holders: { builder: 'builder-x' } })
    const back = renameTeamAgentInTweaks(out, 'builder-x', 'builder')
    expect(back.tweaks).toEqual({})
    expect(back.changed).toBe(true)
  })
})

describe('a node picked for another agent of the renamed role', () => {
  it('keeps that pick when the default holder is renamed', () => {
    const tweaks: ProjectTweaks = { standard: { agents: { build: 'acme-dev' } } }
    const renamed = renameTeamAgentInTweaks({ tweaks, customs: [] }, 'builder', 'builder-x')
    expect(renamed.tweaks.standard?.agents).toEqual({ build: 'acme-dev' })
    expect(renamed.tweaks.holders).toEqual({ builder: 'builder-x' })
    const standard = workflowsOf(renamed.tweaks, [], ['builder-x', 'acme-dev']).find(
      (w) => w.key === 'standard',
    )!
    expect(agentsOf(standard.resolved).build).toEqual({
      name: 'acme-dev',
      source: 'picked',
      picked: 'acme-dev',
      missing: false,
    })
  })
})

describe('the rename helper', () => {
  it('does not change its inputs', () => {
    const tweaks: ProjectTweaks = { standard: { agents: { build: 'acme-dev' } } }
    const customs = [custom('custom-eeeeeeeeee')]
    const before = structuredClone({ tweaks, customs })
    renameTeamAgentInTweaks({ tweaks, customs }, 'builder', 'builder-x')
    renameTeamAgentInTweaks({ tweaks, customs }, 'acme-dev', 'acme-prime')
    expect({ tweaks, customs }).toEqual(before)
  })

  it('reports no change when nothing stored names the agent', () => {
    const tweaks: ProjectTweaks = { standard: { agents: { build: 'acme-dev' } } }
    const out = renameTeamAgentInTweaks({ tweaks, customs: [] }, 'nobody', 'somebody')
    expect(out).toEqual({ tweaks, customs: [], changed: false })
  })
})
