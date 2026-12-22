import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { COMPLEXITIES } from './constants'
import {
  AGENT_LABELS,
  ROLE_MODEL,
  resolveWorkflow,
  WORKFLOW_PRESET_DEFS,
  type ReviewSubStepDef,
  type ResolvedSubStep,
} from './workflow'
import { COMPLEXITY_TABLE } from './resumeTemplates'

const AGENTS_DIR = path.join(import.meta.dirname, '../server/skill/review/agents')
const SKILLS_DIR = path.join(import.meta.dirname, '../server/skill/review/skills')
const WORKFLOW_DIR = path.join(import.meta.dirname, '../server/skill/workflow')

const INVESTIGATION = ['spec', 'hunt', 'refute', 'intent'] as const
const WRITING_OR_MECHANICAL = ['you', 'builder', 'maker', 'runner', 'env', 'verify', 'merge'] as const

/** Every review phase of the standard preset, flattened (the phases are nested in groups). */
function phases(defs: readonly ReviewSubStepDef[]): ReviewSubStepDef[] {
  return defs.flatMap((d) => [d, ...phases(d.children)])
}

describe('the model routing by kind of work (ROLE_MODEL)', () => {
  it('covers every role a step or phase can run as', () => {
    expect(Object.keys(ROLE_MODEL).sort()).toEqual(Object.keys(AGENT_LABELS).sort())
  })

  it('routes investigation to the stronger model and writing or mechanical work to the lighter one', () => {
    for (const role of INVESTIGATION) expect(ROLE_MODEL[role], role).toBe('opus')
    for (const role of WRITING_OR_MECHANICAL) expect(ROLE_MODEL[role], role).toBe('haiku')
  })

  it('never routes to a model the board does not name (Fable is not a routing target)', () => {
    for (const model of Object.values(ROLE_MODEL)) expect(['haiku', 'opus']).toContain(model)
  })

  it('takes Haiku at every complexity in the resume table, high and max included', () => {
    for (const c of COMPLEXITIES) expect(COMPLEXITY_TABLE[c].model, c).toBe('haiku')
  })
})

describe('the model and effort the served workflow gives each step and phase', () => {
  it('gives every review phase the model of its role, and no phase names a model the routing does not', () => {
    const standard = phases(WORKFLOW_PRESET_DEFS.standard.review.phases)
    expect(standard.length).toBeGreaterThan(0)
    for (const p of standard) expect(ROLE_MODEL[p.agent], p.id).toBeDefined()
  })

  it('runs the env and merge phases at low effort and every other phase at the review step’s effort', () => {
    const standard = phases(WORKFLOW_PRESET_DEFS.standard.review.phases)
    for (const p of standard) {
      const mechanical = p.phase === 'env' || p.phase === 'merge'
      expect(p.effort, p.id).toBe(mechanical ? 'low' : null)
    }
  })
})

describe('what get_workflow serves: the model of each step, and of each phase, and its effort', () => {
  const resolvedPhases = (list: readonly ResolvedSubStep[]): ResolvedSubStep[] =>
    list.flatMap((p) => [p, ...resolvedPhases(p.children)])

  it('gives every step the model of its role, in every preset', () => {
    for (const preset of ['light', 'standard', 'thorough', 'maximum'] as const) {
      const wf = resolveWorkflow(preset, null, 'mid')
      expect(wf.steps.length, preset).toBeGreaterThan(0)
      for (const step of wf.steps) expect(step.model, `${preset} ${step.id}`).toBe(ROLE_MODEL[step.agent])
    }
  })

  it('gives each review phase its role’s model, and only env and merge the low effort', () => {
    for (const preset of ['standard', 'thorough', 'maximum'] as const) {
      const review = resolveWorkflow(preset, null, 'mid').steps.find((s) => s.id === 'review')
      expect(review?.review, preset).not.toBeNull()
      const phases = resolvedPhases(review!.review!.phases)
      expect(phases.length, preset).toBeGreaterThan(0)
      for (const p of phases) {
        expect(p.model, `${preset} ${p.id}`).toBe(ROLE_MODEL[p.agent])
        expect(p.effort, `${preset} ${p.id}`).toBe(p.phase === 'env' || p.phase === 'merge' ? 'low' : null)
      }
    }
  })
})

describe('the served agent files name their model and never Fable', () => {
  const agentFiles = fs.readdirSync(AGENTS_DIR).filter((f) => f.endsWith('.md'))

  it('gives each feature-review agent the model of its role in its frontmatter', () => {
    const seen: string[] = []
    for (const file of agentFiles.filter((f) => f.startsWith('feature-review-'))) {
      const role = file.replace(/^feature-review-/, '').replace(/\.md$/, '')
      const head = fs.readFileSync(path.join(AGENTS_DIR, file), 'utf8').split(/\n---\n/)[0]!
      const model = head.match(/^model: (\S+)$/m)?.[1]
      expect(model, file).toBe((ROLE_MODEL as Record<string, string>)[role])
      seen.push(role)
    }
    expect(seen.sort()).toEqual(['env', 'hunt', 'intent', 'merge', 'refute', 'runner', 'spec', 'verify'])
  })

  it('gives each agent with a tools list the report and heartbeat tools every phase writes with', () => {
    for (const file of agentFiles) {
      const head = fs.readFileSync(path.join(AGENTS_DIR, file), 'utf8').split(/\n---\n/)[0]!
      const tools = head.match(/^tools: (.+)$/m)?.[1]
      if (!tools) continue
      for (const needed of [
        'Read',
        'Bash',
        'ToolSearch',
        'mcp__board__write_run_report',
        'mcp__board__heartbeat',
      ]) {
        expect(tools.split(/,\s*/), `${file} needs ${needed}`).toContain(needed)
      }
    }
  })

  it('no served skill defaults a model to the session’s: a phase or run without model= takes its own', () => {
    for (const skill of ['todo-review', 'feature-review', 'review-queue']) {
      const text = fs.readFileSync(path.join(SKILLS_DIR, skill, 'SKILL.md'), 'utf8')
      // The default column of each `model=` row: either apostrophe, so a straight `the session's` is caught too.
      const rows = text.split('\n').filter((line) => line.startsWith('| `model='))
      expect(rows.length, skill).toBeGreaterThan(0)
      for (const row of rows) expect(row, skill).not.toMatch(/\| the session(['’]s| model) \|\s*$/)
    }
  })

  it('never names Fable in a served text', () => {
    const texts = [
      ...agentFiles.map((f) => path.join(AGENTS_DIR, f)),
      path.join(SKILLS_DIR, 'todo-review', 'SKILL.md'),
      path.join(SKILLS_DIR, 'feature-review', 'SKILL.md'),
      path.join(WORKFLOW_DIR, 'review.md'),
      path.join(WORKFLOW_DIR, 'intent.md'),
    ]
    for (const file of texts) expect(fs.readFileSync(file, 'utf8'), file).not.toMatch(/fable/i)
  })
})
