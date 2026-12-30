import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { beforeAll, describe, expect, it } from 'vitest'

import { COMPLEXITIES } from '#/lib/constants'
import {
  REVIEW_ROUND_RECORDS,
  WORKFLOW_PRESET_DEFS,
  WORKFLOW_PRESETS,
  WORKFLOW_STEPS,
  resolveWorkflow,
  type WorkflowPresetId,
} from '#/lib/workflow'

// The db module opens SQLite at import; point it at a throwaway directory before anything loads it.
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-workflow-skills-'))

/**
 * The skills keep the rules that hold in every step and how to read a step; the delegation order, the
 * step procedures and the round counts are the project's workflow, which `get_workflow` serves. These tests
 * read the texts as an agent gets them (the board skill on both transports with an agent token, the session
 * skill, the review bundle's files, AGENTS.md) and the workflow text itself.
 */

// The presets with a review: the Content preset has none, so the review, hunt, early-look and fix-pass texts do not apply to it.
const REVIEW_PRESETS = WORKFLOW_PRESETS.filter((p) => WORKFLOW_PRESET_DEFS[p].steps.includes('review'))

const root = path.join(import.meta.dirname, '..', '..')
const skillDir = path.join(import.meta.dirname, 'skill')
const read = (...parts: string[]) => fs.readFileSync(path.join(...parts), 'utf8').replace(/\r\n/g, '\n')
const review = (p: string) => read(skillDir, 'review', p)
const flat = (text: string) => text.replace(/\s+/g, ' ')

let agents: typeof import('./agents')
let handle: (request: Request) => Promise<Response>
let projectId = 0
beforeAll(async () => {
  agents = await import('./agents')
  const { api } = await import('./api')
  const { api: guard } = await import('./http')
  // As the server answers: a bearer token is an agent.
  const guarded = guard(({ request }: { request: Request }) =>
    api.handle(request, request.headers.has('authorization') ? 'claude' : 'tester'),
  )
  handle = (request) => guarded({ request })
  const { db, schema } = await import('#/db')
  projectId = db.insert(schema.projects).values({ name: 'Acme' }).returning().get().id
  db.insert(schema.repos).values({ projectId, name: 'app', repoPath: '/r/acme' }).run()
})

const asAgent = (pathname: string) =>
  handle(new Request(`http://localhost${pathname}`, { headers: { authorization: 'Bearer gate_test' } }))

/** The board skill as an agent is served it, on each transport. */
async function boardSkills() {
  const out: Record<string, string> = {}
  for (const transport of ['mcp', 'rest'] as const) {
    const res = await asAgent(
      `/api/agent-setup/skill?client=claude${transport === 'rest' ? '&transport=rest' : ''}`,
    )
    expect(res.status).toBe(200)
    out[`board skill (${transport})`] = await res.text()
  }
  return out
}

/** What `get_workflow` serves for a ticket of `complexity` under `preset`, as an agent reads it. */
async function workflowText(preset: string, complexity: string | null) {
  const query = new URLSearchParams({ preset })
  if (complexity) query.set('complexity', complexity)
  const res = await asAgent(`/api/projects/${projectId}/workflow/effective?${query}`)
  expect(res.status).toBe(200)
  return ((await res.json()) as { text: string }).text
}

/** Every text that used to carry the cycle, as served. */
async function servedTexts() {
  const session = await asAgent('/api/agent-setup/session-skill')
  expect(session.status).toBe(200)
  return {
    ...(await boardSkills()),
    'session skill': await session.text(),
    'todo-review-ticket.md': review('agents/todo-review-ticket.md'),
    'todo-review SKILL.md': review('skills/todo-review/SKILL.md'),
    'feature-review SKILL.md': review('skills/feature-review/SKILL.md'),
    'review-queue SKILL.md': review('skills/review-queue/SKILL.md'),
    'AGENTS.md': read(root, 'AGENTS.md'),
  }
}

const frontmatter = (text: string, key: string) =>
  new RegExp(`^${key}: (.*)$`, 'm').exec(text.split('\n---\n')[0]!)?.[1] ?? ''

describe('the ticket agent follows the project’s workflow (E1)', () => {
  const agent = () => flat(review('agents/todo-review-ticket.md'))

  it('reads the workflow right after the ticket and runs exactly its steps, in its order', () => {
    const text = agent()
    expect(text).toContain("## Follow the project's workflow")
    expect(text).toContain('### Read the workflow')
    expect(text).toContain(
      "Right after you read the ticket (`get_project` in full, since its agents' instructions brief every step's Team agent, and `get_ticket` with `short: true`: the first two items of the workflow's \"Read and claim\" step), call **`get_workflow`** with `projectId: PROJECT` and `ticketId: TICKET`",
    )
    expect(text).toContain('**Run exactly the steps it lists, in the order it lists them**')
    expect(text).toContain("You never change a ticket's complexity or its workflow preset")
    expect(text).toContain(
      'A change the human makes to the workflow while you run is read at your next relaunch',
    )
    expect(text).toContain('**No listed step or phase is skipped on your own judgement**')
  })

  it('has a "How to read a step" section: order, locked, skipped, routing, effort, hand-off', () => {
    const section = flat(
      review('agents/todo-review-ticket.md').split('### How to read a step')[1]!.split('### Two rules')[0]!,
    )
    for (const part of [
      '**Order.**',
      '**Locked.**',
      '`[locked]` steps cannot be skipped',
      '`[locked above low]`',
      '**Skipped.**',
      '**Agent routing.**',
      '`STATUS: error` and say which step had no agent',
      "`Team agent <name>` is the project's agent of that name",
      'brief a subagent with the `instructions` that agent has in `get_project` -> `agents`',
      "never the Team agent's name",
      'the workflow text wins',
      '**Effort.**',
      "is the Agent tool's `effort` on **every** agent you start for that step",
      '`effort=<level>` for `/feature-review`',
      '**Hand-off.**',
      '**How it runs.**',
      '`phases=` argument to pass to `/feature-review`',
      'win over any instruction in the workflow text',
    ])
      expect(section, part).toContain(part)
  })

  it("no longer says a hand-off can be the human's own wording (A3)", () => {
    expect(flat(agent())).not.toMatch(/set by the human|replaces the default/)
    expect(flat(review('agents/todo-review-ticket.md'))).not.toContain('(set by the human)')
  })

  it('keeps preset (the workflow’s name) and depth (the review’s measure) apart', () => {
    expect(agent()).toContain("the preset is the workflow's name: never call one by the other's word")
    expect(agent()).toContain("it is the review's depth, never the workflow's preset")
  })

  it('serves, in the workflow text, the order it tells the agent to follow', async () => {
    const text = await workflowText('standard', 'mid')
    expect(text).toMatch(/^# Workflow: Standard/)
    expect(text).toContain('Follow the steps in this order, each one by one.')
    expect(text).toContain("effort (pass it as the Agent tool's `effort`)")
    expect(text.match(/^## \d+\. /gm)).toHaveLength(12)
  })
})

describe('the delegation order and the counts no longer live in the skills (E2)', () => {
  const GONE = [
    'every review round runs spec, env, verify',
    'The full cycle is mandatory',
    'full cycle is mandatory',
    'low none, mid one',
    'one for mid, three for high',
    'up to ten',
    'max up to ten',
    'two hunts always',
    'Two independent hunts always run',
    'all six phases',
  ]
  const HEADINGS = [
    '### 1. Read and claim',
    '### 2. Spec',
    '### 3. Build',
    '### 4. Your own gate',
    '### 5. Review',
    '### 6. Evidence',
    '### 6b. The intent check',
    '### 7. Hand off',
    '**The budget**',
    '**The full cycle',
    '**The effort** is set by the complexity too',
  ]

  it('has none of the removed phrases in any served text, on either transport', async () => {
    for (const [name, text] of Object.entries(await servedTexts())) {
      const folded = flat(text).toLowerCase()
      for (const phrase of GONE) expect(folded, `${name}: ${phrase}`).not.toContain(phrase.toLowerCase())
    }
  })

  it('has none of the removed phrases in the review bundle’s other files either', () => {
    for (const p of agents.reviewBundlePaths().filter((f) => f.endsWith('.md'))) {
      const folded = flat(review(p)).toLowerCase()
      for (const phrase of GONE) expect(folded, `${p}: ${phrase}`).not.toContain(phrase.toLowerCase())
    }
  })

  it('has none of the step headings in the ticket agent', () => {
    const text = review('agents/todo-review-ticket.md')
    for (const heading of HEADINGS) expect(text, heading).not.toContain(heading)
  })

  it('has the descriptions say they follow the project’s workflow instead of listing it', () => {
    const ticket = frontmatter(review('agents/todo-review-ticket.md'), 'description')
    expect(ticket).toContain("by following the project's workflow")
    expect(ticket).toContain('get_workflow')
    const todo = frontmatter(review('skills/todo-review/SKILL.md'), 'description')
    expect(todo).toContain("follows the project's workflow")
    expect(todo).toContain('get_workflow')
    const feature = frontmatter(review('skills/feature-review/SKILL.md'), 'description')
    expect(feature).toContain("the ticket's workflow (get_workflow)")
    const queue = frontmatter(review('skills/review-queue/SKILL.md'), 'description')
    expect(queue).not.toMatch(/spec|hunt|rounds/)
    for (const description of [ticket, todo])
      for (const word of ['two hunts', 'low none', 'mid one', 'high three', 'refute, merge check'])
        expect(description, word).not.toContain(word)
  })
})

describe('the todo-review skill checks a result against the ticket’s workflow (E4)', () => {
  const text = () => flat(review('skills/todo-review/SKILL.md'))

  it('drives Step 4 by the workflow, and says nothing of a cycle of its own', () => {
    expect(text()).toContain(
      "What a ticket must have run comes from its own workflow (`get_workflow` with the ticket: the steps it lists, the review's rounds and phases), not from a cycle written here",
    )
    expect(text()).toContain(
      'every step the workflow lists for the ticket ran, in its order, and those it lists as skipped did not need to',
    )
    expect(text()).toContain(
      "`missingReviewPhases` is empty (it names each phase of the ticket's workflow that its last review round lacks",
    )
    expect(text()).toContain('The intent check ran on the head and its verdict is `matches`')
    expect(text()).not.toMatch(/mid, high or max ticket it names each phase/)
  })

  it('lists each ticket’s effective preset next to its complexity in plan.md, and takes no new argument', () => {
    expect(text()).toContain(
      'its complexity (the `complexity` field of its list row) and the preset of the workflow it follows next to it',
    )
    expect(text()).toContain("else the project's `workflowPreset` from `get_project`")
    const args = review('skills/todo-review/SKILL.md').split('## Arguments')[1]!.split('## Step 1')[0]!
    expect(args).not.toMatch(/workflow=|preset=/)
    expect(args).toContain("The depth is not the workflow's preset")
  })
})

describe('the feature-review skill runs the phases of its plan (E5)', () => {
  const skill = () => review('skills/feature-review/SKILL.md')

  it('takes phases=<list>, from the caller, the ticket’s workflow, or the standard plan', () => {
    const text = flat(skill())
    expect(text).toContain('| `phases=<list>` |')
    expect(text).toContain('`phases=spec,env,verify,hunt,hunt,refute`')
    expect(text).toContain("**`phases=<list>`**: the caller's plan.")
    expect(text).toContain(
      "**On a board ticket without `phases=`**: the ticket's workflow. `get_workflow` with the project and the ticket",
    )
    expect(text).toContain(
      '**No board, no ticket, or a board that does not answer**: **the standard plan**, `spec,env,verify,hunt,hunt,refute`',
    )
    expect(text).toContain('"no workflow: the standard plan"')
  })

  it('runs every phase the plan lists, none skipped because findings look obvious', () => {
    const text = flat(skill())
    expect(text).toContain('**every phase the plan lists runs**')
    expect(text).toContain(
      'None is skipped because the findings look obvious, the change looks small or a finding was already reproduced',
    )
    expect(text).toContain('**Every hunt the plan lists runs.**')
    expect(text).not.toContain('**Two independent hunts always run.**')
    expect(text).toContain('The run follows its plan')
  })

  it('has a token for every phase argument any preset’s review gives', () => {
    const text = skill()
    const tokens = new Set<string>()
    for (const preset of WORKFLOW_PRESETS)
      for (const level of COMPLEXITIES)
        for (const step of resolveWorkflow(preset, undefined, level).steps)
          for (const run of step.review?.runs ?? []) for (const t of run.phasesArg.split(',')) tokens.add(t)
    expect([...tokens].sort()).toEqual(
      ['env', 'hunt', 'hunt-security', 'refute', 'reviewer', 'spec', 'verify'].sort(),
    )
    // `merge` is a custom workflow's only.
    for (const token of [...tokens, 'merge']) expect(text, token).toContain(`| \`${token}\` |`)
  })

  it('documents the single-reviewer plan (phases=reviewer) and the second run’s agent prefix', async () => {
    const text = flat(skill())
    expect(text).toContain('**The single-reviewer plan (`phases=reviewer`).**')
    expect(text).toContain('One reviewer and no other phase.')
    expect(text).toContain('Spawn one `feature-review-hunt` agent')
    expect(text).toContain('`Hunts: one`')
    expect(text).toContain('`not run: single-reviewer plan`')
    expect(text).toContain('| `agent=<prefix>` |')
    // What the workflow tells the ticket agent to pass is what the skill documents.
    const light = await workflowText('light', 'mid')
    expect(light).toContain('Pass to /feature-review: phases=reviewer')
    const maximum = await workflowText('maximum', 'mid')
    expect(maximum).toContain('phases=spec,env,verify,hunt,hunt,hunt-security,refute agents=')
    expect(maximum).toContain('agent=<your name>/review-first')
  })
})

describe('review rounds converge: a severity scale, delta rounds, a spec written once', () => {
  const skill = () => flat(review('skills/feature-review/SKILL.md'))
  const refute = () => review('agents/feature-review-refute.md')
  const section = (text: string, heading: string) => {
    const at = text.indexOf(heading)
    expect(at, heading).toBeGreaterThan(-1)
    const next = text.indexOf('\n## ', at + heading.length)
    return text.slice(at, next === -1 ? undefined : next)
  }

  it('has the refute agent rate from one scale of three levels, each with a definition and an example', () => {
    const text = refute()
    expect(text.match(/^## Severity scale$/gm)).toHaveLength(1)
    const scale = section(text, '## Severity scale')
    const rows = scale.split('\n').filter((l) => /^\| `\w+` \|/.test(l))
    expect(rows.map((l) => /^\| `(\w+)`/.exec(l)![1])).toEqual(['major', 'medium', 'minor'])
    for (const row of rows) {
      const [, definition, example] = row.split(' | ')
      expect(definition!.length, row).toBeGreaterThan(40)
      expect(example!.length, row).toBeGreaterThan(30)
    }
    expect(scale).toContain('| Level | Definition | Example |')
    // No other level is left anywhere in the agent file.
    expect(text).not.toMatch(/\bblocker\b|`bug`|\bbug \|/)
  })

  it('gives every REPRODUCED or TRACED finding a level from that scale, in the table and per candidate', () => {
    const text = flat(refute())
    expect(text).toContain('| ID | Verdict | Severity (`major` \\| `medium` \\| `minor`, `-` when refuted) |')
    expect(text).toContain(
      '- Final severity: `major` | `medium` | `minor` (from the Severity scale; for `REPRODUCED` and `TRACED`)',
    )
    expect(text).toContain(
      "Rate every `REPRODUCED` or `TRACED` candidate from the **Severity scale** below, this file's scale and no other",
    )
    expect(text).not.toContain("using the contract's definitions")
  })

  it('has the orchestrator read the severities from the verdict table, and the refute report count them', () => {
    expect(skill()).toContain(
      "Its verdict table in `04-verdicts.md` is where you read each finding's severity: the Severity column gives every `REPRODUCED` and `TRACED` candidate one of `major`, `medium` or `minor`",
    )
    expect(flat(review('run-reports/refute.md'))).toContain(
      '`counts` with `candidates`, `reproduced`, `traced`, `refuted`, and `major`, `medium`, `minor`',
    )
  })

  it('keeps the verdict line decidable: every rule names a level refute assigns', () => {
    const text = skill()
    expect(text).toContain(
      "| Severity | `major`, `medium` or `minor`, from the fixed scale in the refute agent's file",
    )
    expect(text).toContain(
      'Verdict line: `COULD NOT VERIFY` if any `major` or `medium` finding is only `traced` (its verdict is not `reproduced`, and no run refuted it)',
    )
    expect(text).toContain(
      'the verdict is `COULD NOT VERIFY` for any `major` or `medium` finding that is only `traced` (not reproduced), `DO NOT SHIP` for a reproduced `major`, `SHIP AFTER FIXES` for a reproduced `medium` or `minor`',
    )
    for (const text of [
      skill(),
      flat(review('agents/feature-review-hunt.md')),
      flat(review('skills/feature-review/summary-template.md')),
      flat(review('skills/feature-review/report-template.md')),
    ])
      expect(text).not.toMatch(
        /`blocker`|`bug`|confirmed blocker|confirmed bug|plausible blocker|blocker \| ?bug|blocker\|bug/,
      )
    expect(flat(review('agents/feature-review-hunt.md'))).toContain('- Severity: major | medium | minor')
  })

  it('follows an all-minor round with a delta round, and anything else with a full round, round 1 always full', async () => {
    const wf = flat(await workflowText('standard', 'max'))
    expect(wf).toContain(
      "**A delta round** follows, after round 1, a round whose reproduced findings refute rated all `minor` (the Severity column of that round's `04-verdicts.md`)",
    )
    expect(wf).toContain(
      "(`delta`): verify runs only the fixed findings' criteria, one hunt runs on the fix commits' diff only",
    )
    expect(wf).toContain(
      '**A full round** follows every other round that did not survive: one with any `medium` or `major` reproduced finding',
    )
    expect(wf).toContain('**Round 1 is always a full round** with every phase the workflow lists')
    const text = skill()
    expect(text).toContain(
      "After round 1, a round whose reproduced findings refute rated all `minor` (the Severity column of that round's `04-verdicts.md`) is followed by a **delta round** (`delta`), and only such a round: it had at least one reproduced finding and no intent `does not match` sent it back. In a delta round verify runs only the acceptance criteria of the findings the fix pass fixed",
    )
    expect(text).not.toContain('every criterion no earlier round passed')
    expect(text).toContain("one hunt runs on the fix commits' diff only")
    expect(text).toContain(
      'Every other round that did not survive is followed by a full round with every phase the workflow lists: one with any `medium` or `major` reproduced finding,',
    )
    expect(text).toContain("whatever the severity of that round's findings; round 1 is always a full round.")
    expect(text).toContain('The one hunt reviews the fix diff (`00-diff.patch`) only')
    expect(text).toContain('| `delta` | this run is a **delta round**')
    expect(flat(review('agents/feature-review-verify.md'))).toContain(
      '**In a delta round** (the prompt says `delta`) you run only the acceptance criteria of the findings the fix pass fixed',
    )
    // The served arguments: round 1, a full later round and a delta round, each its own.
    expect(wf).toContain(
      'Pass to /feature-review in round 1: phases=spec,env,verify,hunt,hunt,refute agents=',
    )
    expect(wf).toContain('In a full round after the first: phases=env,verify,hunt,hunt,refute agents=')
    expect(wf).toContain('In a delta round: phases=verify,hunt,refute agents=verify,hunt,refute effort')
    expect(wf).toMatch(/round=<n> delta\./)
  })

  it('lets a criterion stand in a delta round only when a round passed it: a delta round that leaves one unpassed does not survive', async () => {
    const wf = flat(await workflowText('standard', 'max'))
    expect(wf).toContain(
      '**What survives a delta round**: the survival rule, with "every acceptance criterion" read as the ones its verify ran plus the ones an earlier round\'s verify recorded `PASS (reproduced)`. A criterion stands only when a round actually passed it. One that no round has passed (on the **Not yet passed** list: a `FAIL` whose candidate was refuted, an `UNVERIFIED`) and that the delta round\'s verify did not run means the delta round does not survive; the next round is then a full round, which runs every criterion.',
    )
    expect(wf).not.toContain('the others stand from the round that passed them')
    expect(wf).not.toContain('every criterion no earlier round passed')
    expect(wf).toContain(
      "`/feature-review` lists in it, under **Not yet passed**, every earlier criterion that no round's verify has recorded `PASS (reproduced)`.",
    )
    // A delta round that does not survive only for such a criterion is followed by a full round, never a second delta round.
    expect(wf).toContain(
      'A delta round that does not survive only because a criterion that no round has passed was not run by it is followed by a full round, not another delta round.',
    )
    const text = skill()
    expect(text).toContain(
      "one hunt runs on the fix commits' diff only, and refute rates what those two raise",
    )
    expect(text).toContain(
      "A delta round survives only when every acceptance criterion is `PASS (reproduced)` by execution: the ones its verify ran plus the ones an earlier round's verify recorded `PASS (reproduced)`. A criterion that no round has passed (it is on the **Not yet passed** list, Phase 1) and that the delta round did not run makes the round not survive, and the next round is a full round, which runs every criterion.",
    )
    expect(text).toContain(
      "A criterion stands in a later round only when a round's verify actually recorded it `PASS (reproduced)`.",
    )
    expect(text).toContain(
      "Verify runs only the acceptance criteria of the findings the fix pass fixed (the ones appended to `01-spec.md` for this round, Phase 1); a criterion it does not run stands only because an earlier round's verify recorded it `PASS (reproduced)`.",
    )
    // The list is kept by the orchestrator, from the round before, and a refuted FAIL stays on it.
    expect(text).toContain(
      "first note from the old `WORKDIR/02-verification.md` every criterion whose result is not `PASS (reproduced)` and is not `OFF-HOST`, for the spec's **Not yet passed** list",
    )
    expect(text).toContain(
      "Then append to the spec a **Not yet passed** section for this round (headed `## Not yet passed, round <n>`; the earlier sections stay, and the last one is the list in force): every earlier criterion that no round's verify has recorded `PASS (reproduced)`",
    )
    // The spec is never rewritten, not by the orchestrator either: a decision is appended as its own criterion.
    expect(text).toContain(
      'the decided option is appended as its own criterion, source `decision`, and the criterion it replaces is marked `replaced by C<n>`',
    )
    expect(text).toContain('the orchestrator never rewrites it: the spec is append-only')
    expect(text).toContain(
      "A criterion leaves the list only when a round's verify records `PASS (reproduced)`, so a `FAIL` whose candidate refute refuted stays on it.",
    )
    expect(flat(review('agents/feature-review-verify.md'))).toContain(
      "you run only the acceptance criteria of the findings the fix pass fixed (the ones the orchestrator appended to `01-spec.md` for this round). A criterion outside those stands because an earlier round's verify recorded it `PASS (reproduced)`, and is not re-run.",
    )
    expect(flat(review('run-reports/verify.md'))).toContain(
      "in a delta round, the criteria you ran: the fixed findings' ones only",
    )
    expect(flat(review('run-reports/verify.md'))).toContain(
      "(a criterion outside those stands only because an earlier round's verify recorded it `PASS (reproduced)`)",
    )
    expect(flat(review('run-reports/verify.md'))).not.toContain(
      'the others stand from the round that passed them',
    )
  })

  it('names a shape for every round that did not survive, and a full round after an intent return', async () => {
    const full =
      '**A full round** follows every other round that did not survive: one with any `medium` or `major` reproduced finding, and one with no reproduced finding at all, whatever sent it back (a traced finding, a criterion that is not `PASS (reproduced)`, or the works check). A delta round that does not survive only because a criterion that no round has passed was not run by it is followed by a full round, not another delta round.'
    const afterIntent =
      " **A round that follows an intent `does not match` is always a full round**, whatever the severity of that round's findings."
    for (const preset of ['standard', 'thorough', 'maximum'] as const) {
      const wf = flat(await workflowText(preset, 'max'))
      // Only a round-end intent check can send a round back; elsewhere an intent return adds no round.
      const roundIntent = preset !== 'standard'
      expect(wf, preset).toContain(
        `(the Severity column of that round's \`04-verdicts.md\`), and only such a round: it had at least one reproduced finding${roundIntent ? ' and no intent `does not match` sent it back' : ''}.`,
      )
      expect(wf, preset).toContain(
        `${full}${roundIntent ? afterIntent : ''} A full round runs every phase the workflow lists`,
      )
    }
    // The presets with a round-end intent check say it where they describe that check.
    expect(flat(await workflowText('thorough', 'high'))).toContain(
      'the next round, when one is left, is an ordinary round of the budget, and always a full round, never a delta round (the review step\'s "Rounds after the first").',
    )
    expect(flat(await workflowText('maximum', 'high'))).toContain(
      'and the round after it, when one is left, is a full round for both reviews, never a delta round.',
    )
    const text = skill()
    expect(text).toContain(
      "one with no reproduced finding at all, whatever sent it back (a traced finding, a criterion that is not `PASS (reproduced)`, or the works check). A round that follows an intent `does not match` is always a full round, whatever the severity of that round's findings",
    )
    expect(text).toContain(
      "then the gate and the fix check of the workflow's stop rule (no review round is added",
    )
  })

  it('prepares a delta round’s worktree itself, with no checks to run in it', () => {
    const text = skill()
    expect(text).toContain(
      'A delta round has no env phase: the run prepares the worktree itself and writes the small `00-env.md` as the single-reviewer plan does (**The plan**).',
    )
    expect(text).toContain(
      "When `build=` was given and the build record's SHA is the commit under review, the run copies that `.output-e2e` into the worktree and records `E2E_SKIP_BUILD=1` there, as the env agent does.",
    )
    expect(review('agents/feature-review-env.md')).not.toMatch(/scoped checks/i)
    // The run starts a delta round's server itself, and the sentence after it no longer forbids that.
    expect(text).toContain(
      'Where an env phase ran, do not start anything yourself (the server of a delta round, above, is the one thing the run starts), and never reuse anything that was already running.',
    )
    expect(text).not.toContain('Do not start anything yourself, and do not reuse')
  })

  it('lets no agent widen or narrow a round on its own', async () => {
    expect(flat(await workflowText('standard', 'max'))).toContain(
      "Each round's shape comes from this rule, never from your judgement or a phase agent's: you may not widen a round, narrow one or skip a phase on your own.",
    )
    expect(skill()).toContain(
      "No agent widens a round or narrows one beyond what this rule gives, and no phase the round's plan lists is skipped.",
    )
  })

  it('gives a later round the fix diff, with the full diff for reference', () => {
    const text = skill()
    expect(text).toContain(
      'In a round after the first (`round=` above 1), `00-diff.patch` is instead the **fix diff**, `git diff $(git merge-tree --write-tree <last reviewed sha> <merge-base of base and commit> | head -1) <commit>` run in `WORKTREE` (nothing a merge of the base brought), and the full diff above goes to `00-diff-full.patch` for reference.',
    )
    expect(text).toContain('`<last reviewed sha>` is the commit the previous round reviewed')
    expect(text).toContain('Round 1 has only the full diff, as `00-diff.patch`.')
    expect(text).toContain(
      "`00-diff.patch` as the round's diff (the fix diff in a round after the first, with the absolute path of `00-diff-full.patch` for reference)",
    )
    expect(text).toContain('"round": <ROUND>')
  })

  it('takes a later round’s depth from the fix diff by a written rule, and nothing says the depth only moves up', async () => {
    const wf = flat(await workflowText('standard', 'max'))
    expect(wf).toContain(
      '**The depth of a full round after the first** comes from the size of the fix diff, not of the branch: measure in the worktree `git diff --numstat $(git merge-tree --write-tree <last reviewed sha> <merge-base of base and commit> | head -1) <commit>`',
    )
    expect(wf).toContain(
      '(`deep` at 500 lines or 15 files or the class `auth` or `data-model`; `light` at most 50 lines in at most 3 files',
    )
    expect(wf).toContain('A delta round has no depth.')
    const ticketAgent = flat(review('agents/todo-review-ticket.md'))
    expect(ticketAgent).not.toContain('The depth only moves up')
    expect(ticketAgent).not.toContain('even when the fixes made the diff smaller')
    expect(ticketAgent).toContain('a full round after the first measures the fix diff instead')
  })

  it('asks for a class-level fix after two rounds of the same class, and the summary says so', async () => {
    expect(flat(await workflowText('standard', 'max'))).toContain(
      "After two consecutive rounds with reproduced findings of the same class (the same checklist item the hunt filed them under, or the same root cause refute's verdict names), the next fix pass is a **class-level fix**: the builder's brief asks it to narrow the change or redesign the part that keeps producing that class, not to patch the one finding again, and the ticket's summary says the fix pass was class-level and names the class.",
    )
    expect(flat(refute())).toContain('Root cause: one line naming the cause')
  })

  it('writes the spec once, in round 1, and has the orchestrator extend it afterwards', async () => {
    const text = skill()
    expect(text).toContain(
      'The spec is written once, in round 1. In a round after the first no spec agent is spawned (the plan has no `spec` token)',
    )
    expect(text).toContain('**you, the orchestrator, extend it**')
    expect(text).toContain('append one acceptance criterion per finding the fix pass fixed')
    expect(text).toContain('apply every decision the human answered on the ticket since')
    expect(text).toContain(
      'in a round after the first, copy `WORKDIR/01-spec.md` aside first and put it back into the new `WORKDIR`',
    )
    expect(flat(await workflowText('standard', 'max'))).toContain(
      'It is the only round with a `spec` phase: the spec is written once.',
    )
    expect(flat(review('agents/feature-review-spec.md'))).toContain('You run once per review, in round 1')
    expect(flat(review('run-reports/spec.md'))).toContain('A spec runs once per review, in round 1')
    // No later round's served arguments carry the spec.
    for (const preset of REVIEW_PRESETS)
      for (const run of resolveWorkflow(preset, undefined, 'high').steps.find((s) => s.id === 'review')!
        .review!.runs) {
        expect(run.later.phasesArg.split(','), preset).not.toContain('spec')
        expect(run.delta?.phasesArg.split(',') ?? [], preset).not.toContain('spec')
      }
  })

  it('spawns the merge agent only when the base moved, and records base unchanged otherwise', () => {
    const text = flat(section(review('skills/feature-review/SKILL.md'), '## Phase 3b: Merge check'))
    expect(text).toContain('Only when the plan lists it')
    expect(text).toContain(
      'Run `GIT_TERMINAL_PROMPT=0 git -C MAIN fetch origin <base>`, then `git -C WORKTREE merge-base --is-ancestor origin/<base> HEAD`',
    )
    expect(text).toContain(
      'spawn no agent: write `05-merge.md` with `Result: NO ISSUE (base unchanged)` and record it',
    )
    expect(text).toContain('Else spawn `feature-review-merge`')
  })

  it('answers the base question only when the merge check ran, and reads base unchanged as no issue', () => {
    const [before, rest] = skill().split('## Phase 3b: Merge check') as [string, string]
    const at = rest.indexOf('## Phase 4: Report')
    expect(rest.slice(0, at)).toContain('**NO** for a `NO ISSUE` result, else **YES**')
    for (const text of [
      before + rest.slice(at),
      flat(review('skills/feature-review/report-template.md')),
      flat(review('skills/feature-review/summary-template.md')),
    ])
      expect(text).not.toMatch(/base_issue|Base compatibility|latest version of the base/i)
  })

  it('briefs every phase with one block: the ids, the round, the agent name and the template text inline', () => {
    const text = skill()
    expect(text).toContain(
      'Every agent prompt from here on includes: `MAIN`, `WORKTREE`, `WORKDIR`, `SLUG`, the brief block above (its `projectId`, `ticketId`, `runId`, `round`, `agentName` and report template text inline), the full 40-character head SHA',
    )
    expect(text).toContain('**The brief block.**')
    for (const field of [
      'projectId: <id>',
      'ticketId: <id>',
      'runId: <the runId the hand-off answered for this phase>',
      'round: <ROUND, from round=, 1 when not given>',
      "agentName: <the phase's agent name",
      'reportTemplate: |',
    ])
      expect(text).toContain(field)
    expect(text).toContain('${CLAUDE_SKILL_DIR}/../../run-reports/<agent>.md')
    expect(text).toContain("Never put a template path in a phase's brief")
    expect(text).toContain('The phase agent starts no span of its own')
    // The single-reviewer plan's brief names the block too.
    expect(text).toContain(
      'what every agent prompt includes (Setup: the brief block with `projectId`, `ticketId`, `runId`, the full 40-character head SHA, the round, the browser flag, `agentName` and its report template text inline among them)',
    )
    expect(text).not.toContain("absolute path of the phase's run-report template")
    expect(text).not.toContain('absolute path of its run-report template')
    for (const agent of ['refute', 'spec', 'verify', 'merge', 'hunt']) {
      const input = flat(section(review(`agents/feature-review-${agent}.md`), '## Input'))
      for (const field of ['`projectId`', '`ticketId`', '40-character head SHA', '`round`', 'browser flag'])
        expect(input, `${agent}: ${field}`).toContain(field)
      expect(input, agent).toContain('brief block')
      for (const field of ['`runId`', '`agentName`', 'report template text inline'])
        expect(input, `${agent}: ${field}`).toContain(field)
      expect(input, agent).not.toContain('absolute path of your run-report template')
    }
    const envInput = flat(section(review('agents/feature-review-env.md'), '## Input'))
    expect(envInput).toContain('Your brief block: `projectId`, `ticketId`, `runId`, `round`, `agentName`')
    expect(envInput).toContain('You start no span of your own')
    // The intent agent's Input admits its brief block (only its identity and template fields), and nothing
    // of the spec, the plan or the findings.
    const intentInput = flat(section(review('agents/feature-review-intent.md'), '## Input'))
    expect(intentInput).toContain('Only these, and nothing else:')
    expect(intentInput).toContain('**Your brief block**')
    for (const field of [
      '`projectId`',
      '`ticketId`',
      '`runId`',
      '`round`',
      '`agentName`',
      'report template text inline',
    ])
      expect(intentInput, `intent input: ${field}`).toContain(field)
    expect(intentInput).toContain(
      "It carries no part of the spec, the plan, the review's findings or the agents' posts.",
    )
  })

  it('grants the spec and intent agents the board tools they are told to use', () => {
    const granted = [
      'mcp__board__write_run_report',
      'mcp__board__post_update',
      'mcp__board__list_run_reports',
      'mcp__board__get_run_report',
      'mcp__board__heartbeat',
      'mcp__board__start_span',
      'mcp__board__end_span',
      'mcp__board__start_wait',
      'mcp__board__end_wait',
    ]
    for (const agent of ['spec', 'intent']) {
      const file = review(`agents/feature-review-${agent}.md`)
      const toolsLine = file.split('\n').find((l) => l.startsWith('tools:'))!
      expect(toolsLine, agent).toContain('Read, Glob, Grep, Bash, Write, ToolSearch,')
      for (const tool of granted) expect(toolsLine, `${agent}: ${tool}`).toContain(tool)
      const body = flat(file)
      expect(body, agent).toContain('brief block')
      expect(body, agent).toContain('closes the run opened by the hand-off')
      expect(body, agent).toMatch(/start no span of your own/i)
    }
  })

  it('gives the runner, review-queue and the ticket agent the same brief block and no-own-span rule', () => {
    const runner = flat(review('agents/feature-review-runner.md'))
    expect(runner).toContain("Your run is the one the orchestrator's `handoff` opened")
    expect(runner).toContain('your brief block carries its full text inline')
    expect(runner).toContain("the block's `runId`")
    expect(runner).toContain('you start no span of your own')
    expect(runner).toContain('`MODEL` (optional)')
    expect(runner).toContain('`EFFORT` (optional)')
    expect(runner).toContain('`model=<MODEL>`')
    expect(runner).not.toContain('`start_span` with `phase: review`')
    expect(runner).not.toContain('`run-reports/runner.md` in the review bundle, beside `agents/`')

    const queue = flat(review('skills/review-queue/SKILL.md'))
    expect(queue).toContain("call `handoff` on that ticket with `to` the runner's `agentName`")
    expect(queue).toContain(
      'its last segment must name the runner role: e.g. `review-queue/runner-1`, or `runner-1` with no prefix; a name like `runner-pr-<N>` is not read as a runner',
    )
    expect(queue).toContain('capture the `runId` it answers')
    expect(queue).toContain('brief block')
    expect(queue).toContain('MODEL=<name>')
    expect(queue).toContain('EFFORT=<level>')
    expect(queue).toContain('${CLAUDE_SKILL_DIR}/../../run-reports/runner.md')
    expect(queue).toContain('never a path')
    expect(queue).toContain('starts no span of its own')
    expect(queue).toContain(
      "`model` (the model you passed on its Agent call; one the board's hand-off accepts)",
    )

    const ticket = flat(review('agents/todo-review-ticket.md'))
    expect(ticket).toContain('`handoff` before you brief any agent')
    expect(ticket).toContain('Give every agent you brief one block:')
    expect(ticket).toContain(
      '`projectId`, `ticketId`, `runId`, `round` (the review round, or null outside a review), `agentName`',
    )
    expect(ticket).toContain('report template pasted inline')
    expect(ticket).toContain('${CLAUDE_SKILL_DIR}/../../run-reports/<agent>.md')
    expect(ticket).toContain('starts no span of its own')
    expect(ticket).toContain('`write_run_report` with that `runId` closes the run')
    expect(ticket).toContain('`handoff` back with `from` its name when it returns')
    expect(ticket).toContain('`start_span` / `end_span` for a step you run yourself')
    expect(ticket).toContain(
      "`model` the step's own (`get_workflow`'s `model`; for a review phase agent its own entry's `model`",
    )

    const orchestrator = flat(review('skills/todo-review/SKILL.md'))
    expect(orchestrator).toContain("Put the `runId` it answers in the ticket agent's brief")
    expect(orchestrator).toContain('brief block')
    expect(orchestrator).toContain('${CLAUDE_SKILL_DIR}/../../run-reports/<agent>.md')
    expect(orchestrator).toContain('never a path')
    expect(orchestrator).toContain('starts no span of its own')
    expect(orchestrator).toContain('`write_run_report` passing that `runId`')
    expect(orchestrator).toContain('`start_span` / `end_span` only for a step they run themselves')
  })

  it('threads model= from the review arguments into the phase hand-offs, and review-queue passes it through', () => {
    const text = skill()
    expect(text).toContain('| `model=<name>` | the model every phase runs on')
    expect(text).toContain("`model` (the phase's model, from the workflow:")
    expect(text).toContain('the stronger or the lighter model, or `model=` when given)')
    expect(text).toContain("Pass each phase's `model` on its Agent call and on its `handoff`")
    expect(text).toContain("guess the session's model")
    const runner = flat(review('agents/feature-review-runner.md'))
    expect(runner).toContain('passed to the skill as `model=<MODEL>`')
    const queue = flat(review('skills/review-queue/SKILL.md'))
    expect(queue).toContain("handoff` on that ticket with `to` the runner's `agentName`")
    expect(queue).toContain(
      "`model` (the model you passed on its Agent call; one the board's hand-off accepts)",
    )
  })

  it('todo-review carries MODEL to the ticket agent only, and no review phase is passed the ticket agent’s model', async () => {
    const todo = flat(review('skills/todo-review/SKILL.md'))
    expect(todo).toContain('`MODEL=<name>` when `model=` was given')
    expect(todo).toContain('`model` on the Agent call: `model=` when given, else the lighter model')
    const ticket = review('agents/todo-review-ticket.md')
    const input = flat(section(ticket, '## Input'))
    expect(input).toContain(
      "`MODEL` (optional): the model this ticket agent runs on, from the todo-review skill's `model=`",
    )
    // The ticket agent's own model never reaches the review phases: each runs on its own model (no override).
    expect(input).toContain('It is never passed to `/feature-review`')
    expect(flat(ticket)).toContain(
      "`model` the step's own (`get_workflow`'s `model`; for a review phase agent its own entry's `model`",
    )
    const reviewStep = flat(read(skillDir, 'workflow', 'review.md'))
    expect(reviewStep).not.toContain('model=<MODEL>')
    expect(flat(await workflowText('standard', 'mid'))).not.toContain('model=<MODEL>')
  })

  it('the default builder instructions use the brief block, inline template and no-own-span rule', async () => {
    const { DEFAULT_AGENTS } = await import('./defaultAgents')
    const b = flat(DEFAULT_AGENTS.find((a) => a.name === 'builder')!.instructions)
    expect(b).toContain('your brief block carries its full text inline')
    expect(b).toContain("the block's `runId`")
    expect(b).toContain('you start no span of your own')
    expect(b).toContain('A second write with the same `runId` replaces the first')
    expect(b).toContain('a report with no non-empty section is refused')
    expect(b).toContain('run-reports/builder.md')
  })

  it('the MCP instructions, AGENTS.md and REST routes say the hand-off opens the run and the report closes it', async () => {
    const { handleMcp } = await import('./mcp')
    const res = await handleMcp(
      new Request('http://localhost/api/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: 'Bearer gate_test',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 't', version: '1' },
          },
        }),
      }),
      'claude',
    )
    const instructions = ((await res.json()) as { result: { instructions: string } }).result.instructions
    expect(flat(instructions)).toContain(
      "the hand-off opens the run, its runId goes in the sub-agent's brief, and the sub-agent starts no span of its own: its report with that runId closes the run",
    )
    expect(flat(instructions)).not.toContain('record its own spans with agent: its name')
    const doc = flat(read(root, 'AGENTS.md'))
    expect(doc).toContain(
      "the hand-off opens the run, its `runId` goes in the sub-agent's brief, and the sub-agent starts no span of its own: its report with that `runId` closes the run",
    )
    expect(doc).not.toContain("record the sub-agent's spans with `agent`: its name")
    const { TOOL_ROUTES } = await import('./skill/rest')
    expect(TOOL_ROUTES.write_run_report).toContain('a second write with the same runId replaces the first')
    expect(TOOL_ROUTES.write_run_report).toContain(
      'sections: at least one non-empty, a report with no section is refused',
    )
    expect(TOOL_ROUTES.handoff).toContain('the hand-off opens the run')
  })

  it('gives the round records as the exact calls the board reads', () => {
    const text = skill()
    const call = ({ phase, note }: { phase: string; note: string }) =>
      `\`start_span\` with \`phase: "${phase}"\`, \`round: <ROUND>\`, \`note: "${note}"\`, then \`end_span\` on the \`spanId\``
    expect(text).toContain(call(REVIEW_ROUND_RECORDS.delta))
    expect(text).toContain(call(REVIEW_ROUND_RECORDS.baseUnchanged))
    expect(text).toContain('in round 1 the record counts for nothing')
  })

  it('says in the served texts what the check accepts in a later round', async () => {
    const standard = flat(await workflowText('standard', 'max'))
    expect(standard).toContain(
      'round 1 needs every phase; a later round every phase but the spec; a delta round, recorded as one by `/feature-review`, one verify and one hunt per review of the round.',
    )
    expect(flat(await workflowText('maximum', 'high'))).toContain(
      'so the board needs two `verify` and two `hunt` runs.',
    )
    expect(flat(await workflowText('thorough', 'high'))).toContain('A delta round runs no security hunt')
    const light = flat(await workflowText('light', 'high'))
    expect(light).toContain('expects one `hunt` run in the last round and nothing else, in every round')
    expect(light).toContain('this review has no delta round: every round is the one reviewer')
    expect(light).toContain('Pass to /feature-review: phases=reviewer')
  })
})

describe('the board skill, AGENTS.md, the session skill and review-queue point at the workflow (E6)', () => {
  it('has the board skill on both transports name get_workflow and keep the blind brief', async () => {
    for (const [name, text] of Object.entries(await boardSkills())) {
      const t = flat(text)
      expect(t, name).toContain('`get_workflow`')
      expect(t, name).toContain("**The project's workflow sets the cycle.**")
      expect(t, name).toContain('Run exactly the steps it lists, in its order')
      expect(t, name).toContain(
        "never the builder's plan, the spec, the review's findings or the options an agent put on a card",
      )
      expect(t, name).toContain(
        '`missingReviewPhases` for a ticket whose project has a software kind, whose workflow lists a review for it',
      )
      expect(t, name).toContain("the phases of the ticket's workflow its last review round lacks")
    }
  })

  it('has AGENTS.md say the same, and stay in step with board.md', () => {
    const agentsDoc = flat(read(root, 'AGENTS.md'))
    const board = flat(read(skillDir, 'board.md'))
    for (const sentence of [
      "**The project's workflow sets the cycle.**",
      'Run exactly the steps it lists, in its order, each as its text says; a workflow change made while you work is read at your next relaunch.',
      'None is skipped because findings look obvious, the change looks small or a finding was already reproduced; each phase posts its result, so a skipped phase is visible.',
      "then the gate and the review step's fix check (no review round is added), then the intent check again",
      'a review round that does not survive goes back to the builder',
      'the build goes to hand-off only with evidence for every criterion',
      "the **intent** agent runs at its workflow step's effort (`auto` by default in every preset, which follows the ticket's complexity) before the hand-off",
      'Max is for work built from scratch (a whole site or app, a new product or standalone service); a feature in an existing codebase is at most high, however difficult.',
    ]) {
      expect(agentsDoc, `AGENTS.md: ${sentence}`).toContain(sentence)
      expect(board, `board.md: ${sentence}`).toContain(sentence)
    }
    expect(agentsDoc).toContain('each phase of that workflow its last review round lacks')
  })

  it('has AGENTS.md and the board skill relay a send-back with the human’s words and its checks', () => {
    for (const [name, doc] of [
      ['AGENTS.md', flat(read(root, 'AGENTS.md'))],
      ['board.md', flat(read(skillDir, 'board.md'))],
    ] as const) {
      expect(doc, name).toContain('relay_send_back')
      expect(doc, name).toContain('set_send_back_checks')
      expect(doc, name).toContain('their words verbatim')
    }
  })

  it('has the session skill send the cycle to the workflow, without copying it', () => {
    const session = flat(read(skillDir, 'session.md'))
    expect(session).toContain("the order of it is the project's workflow (`get_workflow`")
    expect(session).toContain('you never change it')
    expect(session).not.toMatch(/writes the spec, starts the builder/)
  })

  it('lets the session skill send back a ticket without a preview only when the workflow does not skip the step', () => {
    const session = flat(read(skillDir, 'session.md'))
    expect(session).toContain(
      "is not handed off (unless the ticket's workflow lists the preview step as skipped, turned off on the Workflow page, which the summary says)",
    )
  })

  it('has review-queue hand the build cycle to the project’s workflow', () => {
    const queue = flat(review('skills/review-queue/SKILL.md'))
    expect(queue).toContain("the build cycle of the project's workflow (`get_workflow`")
    expect(queue).toContain("the rounds a ticket gets are the workflow's for its level")
    expect(queue).toContain(
      "including the intent agent, which runs at the effort its workflow step gives (`auto` by default in every preset, which follows the ticket's complexity: low for low, medium for mid and high, high for max)",
    )
  })
})

describe('the seeded default agents no longer assert an unconditional order (E7)', () => {
  it('says "as many as the workflow lists" and keeps the stored texts of existing projects alone', async () => {
    const { DEFAULT_AGENTS } = await import('./defaultAgents')
    const note = (name: string) => flat(DEFAULT_AGENTS.find((a) => a.name === name)!.delegation)
    expect(note('hunt')).toContain('As many independent hunts run as the workflow lists')
    expect(note('hunt')).not.toContain('Two independent hunts always')
    expect(note('refute')).toContain('every **hunt** the workflow lists')
    expect(note('builder')).toContain("How many review rounds the ticket gets is its workflow's")
    expect(note('intent')).toContain("the review step's fix check (no review round is added)")
    for (const agent of DEFAULT_AGENTS)
      expect(flat(agent.delegation), agent.name).not.toMatch(/up to ten|three for high|all six phases/)
    // The page's "add defaults" fills in what is missing and never rewrites an agent the project has.
    const { addDefaultAgents } = await import('./defaultAgents')
    const { createAgent, listAgents } = await import('./projectAgents')
    const { db, schema } = await import('#/db')
    const id = db.insert(schema.projects).values({ name: 'Stored' }).returning().get().id
    createAgent(id, { name: 'hunt', instructions: 'mine', delegation: 'Two hunts always.' }, 'tester')
    addDefaultAgents(id, 'tester')
    expect(listAgents(id).find((a) => a.name === 'hunt')!.delegation).toBe('Two hunts always.')
  })
})

describe('the step procedures are served only by get_workflow (E8, D3)', () => {
  it('keeps skill/workflow/* out of the review bundle and the tar', () => {
    expect(agents.reviewBundlePaths().filter((p) => /workflow/i.test(p))).toEqual([])
    const tar = agents.reviewBundle().toString('latin1')
    expect(tar).not.toMatch(/skill\/workflow/)
  })

  it('serves what the ticket agent lost, step by step, so nothing was cut', async () => {
    const mid = flat(await workflowText('standard', 'mid'))
    const low = flat(await workflowText('standard', 'low'))
    const must: [string, string][] = [
      // claim
      ['git -C REPO worktree add -b <branch> <path> origin/BASE', mid],
      ['`cp -al <prepared>/node_modules <path>/node_modules`', mid],
      ['`add_workspace` with its `path` and `branch` at once', mid],
      ['a ticket with an empty body and a screenshot is a bug report', mid],
      // spec, and the no-spec path
      ['WORKDIR/01-spec.md', mid],
      ['Post its result on the ticket `as` the agent this step names', mid],
      ['Ask the decisive questions here, all at once, before any build', mid],
      ['write its acceptance criteria yourself', low],
      // build
      ['**With no spec: the builder codes and verifies itself.**', low],
      ['the holder line `#<TICKET> builder <ISO time>`', mid],
      // gate
      ['`WORKDIR/02-build.md`', mid],
      ['`.skip(`', mid],
      ['`depth.md`', mid],
      ['Each return sends the builder back again, with no card and no cap', mid],
      // review
      ['`QUEUE/ledger.jsonl`', mid],
      ['`git -C <worktree> merge-base --is-ancestor origin/BASE HEAD`', mid],
      ['**The budget** is the `rounds` this workflow lists', mid],
      ['Survives when:', mid],
      ['phases=spec,env,verify,hunt,hunt,refute agents=', mid],
      ["Pass it as the Agent tool's `effort` on every subagent you start for the round", mid],
      // preview, intent
      ['`start_run` it (or `start_preview` on the workspace)', mid],
      ['The preview comes before the move to review, never after it', mid],
      ["Never give it the builder's plan, the spec, the review's findings", mid],
      // push, pr, ci, summary, hand-off
      ['`git -C <worktree> push -u origin <branch>`', mid],
      ['`post_review_result`', mid],
      ['`gh pr checks <number> --watch`', mid],
      ['CI run locally: green on <sha>', mid],
      ['`set_ticket_summary`', mid],
      ['`missingRunReports`', mid],
      ['`missingReviewPhases`', mid],
    ]
    for (const [phrase, text] of must) expect(text, phrase).toContain(flat(phrase))
  })
})

describe('the repo says nothing of the board’s tickets, hosts or private paths (E9)', () => {
  // Built from parts so this file does not contain the patterns it looks for.
  const banned = [
    new RegExp(`#${'9'}\\d\\d\\b`),
    new RegExp(`ticket ${'9'}\\d\\d`, 'i'),
    new RegExp(`localhost:${'47'}100`),
    new RegExp(`/${'home'}/`),
  ]

  it('has none of it in the new workflow files', () => {
    const files = [
      ...fs.readdirSync(path.join(skillDir, 'workflow')).map((f) => path.join(skillDir, 'workflow', f)),
      path.join(root, 'src', 'lib', 'workflow.ts'),
      path.join(root, 'src', 'server', 'workflow.ts'),
      path.join(root, 'src', 'server', 'workflowSkills.test.ts'),
      path.join(root, 'src', 'server', 'skill', 'review', 'agents', 'todo-review-ticket.md'),
      path.join(root, 'src', 'server', 'skill', 'review', 'skills', 'feature-review', 'SKILL.md'),
    ]
    for (const file of files) {
      const text = fs.readFileSync(file, 'utf8')
      for (const pattern of banned) expect(text, `${path.basename(file)}: ${pattern}`).not.toMatch(pattern)
    }
  })
})

describe('the README documents the workflow (I1)', () => {
  const readme = () => read(root, 'README.md')

  it('has a Workflow section: presets, tweaks, locked steps, the ticket override, get_workflow and the query', () => {
    const section = flat(readme().split('\n## Workflow\n')[1]!.split('\n## ')[0]!)
    for (const part of [
      'Light',
      'Standard',
      'Thorough',
      'Maximum',
      '**Tweakable, per preset.**',
      'the review rounds per complexity (0 to 12)',
      '**Locked steps** cannot be turned off',
      '**Your own workflows, per project.**',
      "**A ticket's own workflow.**",
      '`workflowPreset`',
      '`get_workflow`',
      '`GET /api/projects/:id/workflow/effective?ticketId=`',
      '`?preset=` and `?complexity=`',
    ])
      expect(section, part).toContain(part)
  })

  it('names the Team agent among what is tweakable, and promises no edited text (A10)', () => {
    const section = flat(readme().split('\n## Workflow\n')[1]!.split('\n## Cleanup\n')[0]!)
    const tweakable = section.slice(
      section.indexOf('**Tweakable, per preset.**'),
      section.indexOf('**Team agents.**'),
    )
    expect(tweakable).toContain('the Team agent each agent-starting step and each review phase runs')
    expect(tweakable).toContain('no text is written in the workflow')
    expect(section).not.toMatch(/hand-off instruction|edited.instructions|instructions\?/i)
    expect(section).toContain('briefs that agent with the instructions it has in the Team')
    expect(section).toContain("A step's span, run report and `agentName` always carry its **role**")
  })

  it('lists each new route and field in the REST table', () => {
    const rows = readme()
      .split('\n')
      .filter((l) => l.startsWith('|'))
    const row = (needle: string) => rows.find((l) => l.includes(needle))
    expect(row('`/api/projects/:id/workflow`')).toContain('{active, fellBack, team, presets[]}')
    expect(row('`/api/projects/:id/workflow/:preset`')).toContain('{order?, steps?, agents?, rounds?}')
    expect(row('`/api/projects/:id/workflow/:preset`')).toContain('`steps`: `{enabled?, effort?}`')
    expect(row('`/api/projects/:id/workflow/:preset`')).not.toContain('instructions?')
    expect(row('`/api/projects/:id/workflow/effective?ticketId=`')).toContain('get_workflow')
    expect(row('`/api/projects/:id/workflow/custom`')).toContain('`{name, from}`')
    expect(row('`/api/projects/:id/workflow/custom/:workflowId`')).toContain('renames')
    expect(row('`workflowPreset` on GET `/api/projects/:id`')).toBeDefined()
    expect(
      rows.find((l) => l.includes('`/api/projects/:id/tickets`') && l.includes('`/api/tickets/:id`')),
    ).toContain('`workflowPreset` on create and PATCH')
  })
})

describe('review fix pass: one folder per review, the plan of a skipped review, and the switches', () => {
  const skill = () => flat(review('skills/feature-review/SKILL.md'))

  it('gives each of a round’s reviews its own folder, claim, worktree and ledger line (C1)', async () => {
    const text = skill()
    expect(text).toContain(
      '`SLUG` = `<repo-dir-name>-<target>` (e.g. `myapp-pr-123`, `webapp-diff`), and `<repo-dir-name>-<target>-<AGENT_TAG>` when `agent=<prefix>` was given',
    )
    expect(text).toContain("(`AGENT_TAG` = the prefix's last segment")
    expect(text).toContain('never share a folder, a claim or a worktree')
    // A claim is cleared by a ledger line of the same target and the same agent only.
    expect(text).toContain(
      'no entry for this target (and this `agent`, when `agent=` was given) written after the claim',
    )
    expect(text).toContain('plus `"agent": "<the agent= prefix>"` when `agent=` was given')
    expect(text).toContain('never the review of the same target by a run with another prefix or none')
    // The workflow tells the agent the paths and the reconcile reads both folders.
    const maximum = flat(await workflowText('maximum', 'mid'))
    expect(maximum).toContain("the first run's folder is `QUEUE/<SLUG>/` for that agent's SLUG")
    expect(maximum).toContain('the folder of its own SLUG for `<your name>/review-second`')
    expect(maximum).toContain("from each review's own `review.md` in its folder above")
    expect(maximum).toContain(
      "only the ledger line that names that same agent counts (its `path` is that run's own folder",
    )
    expect(maximum).toContain("so the first review's line never makes the second unnecessary")
    // The suffixes the workflow passes are the folders' tags.
    expect(maximum).toContain('agent=<your name>/review-first')
    expect(maximum).toContain('agent=<your name>/review-second')
  })

  it('names the plan when the ticket’s workflow lists its review as skipped but one is asked for (C2)', async () => {
    const text = skill()
    expect(text).toContain(
      'When that workflow lists the ticket\'s review as skipped (a low ticket, no rounds for its level, or the review step turned off) it gives no `phases=`; if a review is asked for anyway (a queue review of its PR, a person\'s request), run the standard plan and say so in the report: "workflow lists no review for this ticket: the standard plan"',
    )
    expect(text).toContain('A workflow whose review is Light gives `phases=reviewer`, and that is the plan.')
    const queue = flat(review('skills/review-queue/SKILL.md'))
    expect(queue).toContain('**The plan follows the workflow.**')
    expect(queue).toContain('a project on the Light workflow is reviewed by one reviewer')
    expect(queue).toContain("The runner's `NOTES` names the plan it used")
    expect(flat(review('agents/feature-review-runner.md'))).toContain(
      'the plan the review ran when it was not the standard one',
    )
  })

  it('has the hand-off, the board skill, AGENTS.md, the ticket agent and todo-review follow a switched-off step (C7)', async () => {
    const rule = 'its items are not run and not required'
    const boardTexts = await boardSkills()
    for (const [name, text] of Object.entries(boardTexts)) {
      const t = flat(text)
      expect(t, name).toContain("**The project's workflow decides which of these run.**")
      expect(t, name).toContain(rule)
      expect(t, name).toContain(
        'The push, the pull request and the summary are locked: they are always done.',
      )
      // The always-on phrases stay.
      expect(t, name).toContain('Preview running, started before the move to review.')
    }
    const agentsDoc = flat(read(root, 'AGENTS.md'))
    expect(agentsDoc).toContain("**The project's workflow decides which of these run.**")
    expect(agentsDoc).toContain(rule)
    expect(agentsDoc).toContain(
      'The push, the pull request and the summary are locked: they are always done.',
    )
    const ticketAgent = flat(review('agents/todo-review-ticket.md'))
    expect(ticketAgent).toContain('The preview comes before the move to review, never after it')
    expect(ticketAgent).toContain(
      'A step the workflow lists as skipped because the human turned it off on the Workflow page (the preview, or CI) is not run and not required',
    )
    expect(ticketAgent).toContain(
      'The push, the pull request and the summary are locked and are always done.',
    )
    const orchestrator = flat(review('skills/todo-review/SKILL.md'))
    expect(orchestrator).toContain(
      "not required when the ticket's workflow lists CI as skipped, turned off on the Workflow page",
    )
    expect(orchestrator).toContain(
      "(unless the ticket's workflow lists the preview step as skipped: then none is required and the summary says it was turned off on the Workflow page)",
    )
  })

  it('has the single-reviewer plan prepare the worktree and the env file, as Phase 1b does for a hunt (C1)', () => {
    const text = skill()
    expect(text).toContain(
      'There is no env phase, so **the run itself prepares the worktree** before it spawns the reviewer, as Phase 1b does for a hunt',
    )
    expect(text).toContain(
      "a prepared `node_modules` copied by hardlink with `cp -al` into a real directory, never a symlink or a junction, or the project's own install",
    )
    expect(text).toContain('write a small `00-env.md` with the test command that runs from the worktree')
    expect(text).toContain('and `Servers: none started`')
    expect(text).toContain("tell it the test slots' rule")
    expect(text).toContain(
      'it starts it itself on a free port, from the worktree, calls only that port, and stops it by the PID it recorded',
    )
    // Light's other rules stay: no spec file, no refute or merge, the survival rule of the workflow.
    expect(text).toContain('there is no `01-spec.md`, `02-verification.md`')
    expect(text).toContain('`Refutation: none (single reviewer)`')
  })

  it('has every place that asks for the intent verdict allow for the check turned off for a low ticket (C2)', async () => {
    const boardTexts = await boardSkills()
    for (const [name, text] of Object.entries(boardTexts)) {
      const t = flat(text)
      expect(t, name).toContain(
        '**When the workflow lists the intent step as skipped for the ticket** (a low ticket with the check turned off on the Workflow page; above low it is locked and always runs), no intent check is run and none is required before the hand-off or the push, and the summary says it was turned off on the Workflow page.',
      )
    }
    const agentsDoc = flat(read(root, 'AGENTS.md'))
    expect(agentsDoc).toContain('**When the workflow lists the intent step as skipped for the ticket**')
    const orchestrator = flat(review('skills/todo-review/SKILL.md'))
    expect(orchestrator).toContain(
      'its verdict is `matches`, unless the workflow lists the intent step as skipped for the ticket (a low ticket with the check turned off on the Workflow page): then none ran, none is required',
    )
    const ticketAgent = flat(review('agents/todo-review-ticket.md'))
    expect(ticketAgent).toContain(
      'When the workflow lists the intent step as skipped for the ticket (a low ticket with the check turned off on the Workflow page), you run no intent check and none is required before the push and the hand-off',
    )
    expect(flat(skill())).toContain(
      "When the ticket's workflow lists the intent step as skipped (a low ticket with the check turned off on the Workflow page), no check runs and none is required.",
    )
  })

  it('lets a ticket whose workflow lists no review have no depth, and one that lists a review have one (C8)', () => {
    const ticketAgent = flat(review('agents/todo-review-ticket.md'))
    expect(ticketAgent).toContain('When the workflow lists no review for the ticket there is no depth')
    expect(ticketAgent).toContain(
      'A ticket whose workflow lists a review round for it, a low one included, has one and gets a depth.',
    )
    expect(ticketAgent).toContain('none (no review for this ticket: <low ticket | no rounds | review off>)')
    expect(ticketAgent).not.toContain('(low: no review)')
    const orchestrator = flat(review('skills/todo-review/SKILL.md'))
    expect(orchestrator).toContain(
      "Skip this measure when the ticket's workflow lists no review round for it (a low ticket, a level with no rounds, or the review turned off)",
    )
    expect(orchestrator).toContain('a low ticket included, a review ran and is required')
    expect(orchestrator).not.toContain('A low ticket skips this measure')
  })
})

describe('review fix pass: the intent effort, the browser rule and the screenshot source', () => {
  it('says the intent agent runs at the effort its workflow step gives, in every text that names its effort (C4)', async () => {
    const stale = [
      /always runs at/i,
      /runs at `?low`? effort,? whatever/i,
      /at `low` effort,? whatever/i,
      /effort low \(the Agent tool's `effort: low`\) for every complexity/i,
      /(?:`low`|low) unless the human set/i,
      /intent check at `?low`?/i,
      /\bintent agent[^.]{0,80}`?low`? by default/i,
      /\bintent (?:agent|check)[^.]{0,100}\bruns at `?low`?\b/i,
      /each with (?:a|its) screenshot\b/i,
      /the preview is started first, with its screenshots, and the check/i,
      /drive the running preview\b/i,
    ]
    const texts: Record<string, string> = {
      ...(await servedTexts()),
      'feature-review-intent.md': review('agents/feature-review-intent.md'),
      'mcp.ts': read(skillDir, '..', 'mcp.ts'),
      'defaultAgents.ts': read(skillDir, '..', 'defaultAgents.ts'),
      'workflow/review.md': read(skillDir, 'workflow', 'review.md'),
      'workflow/review.thorough.md': read(skillDir, 'workflow', 'review.thorough.md'),
      'workflow/review.maximum.md': read(skillDir, 'workflow', 'review.maximum.md'),
    }
    expect(flat(texts['workflow/review.md']!)).toContain(
      "The one exception is the intent agent: it runs at the intent step's effort, `auto` by default in every preset, which follows the ticket's complexity: low for low, medium for mid and high, high for max, unless the human set another.",
    )
    for (const [name, text] of Object.entries(texts))
      for (const re of stale) expect(flat(text), `${name}: ${re}`).not.toMatch(re)
    const step =
      "the effort its workflow step gives (`auto` by default in every preset, which follows the ticket's complexity: low for low, medium for mid and high, high for max)"
    for (const [name, text] of [
      ['board skill', (await boardSkills())['board skill (mcp)']!],
      ['AGENTS.md', read(root, 'AGENTS.md')],
      ['feature-review', review('skills/feature-review/SKILL.md')],
      ['review-queue', review('skills/review-queue/SKILL.md')],
      ['todo-review', review('skills/todo-review/SKILL.md')],
      ['ticket agent', review('agents/todo-review-ticket.md')],
    ] as const)
      expect(flat(text), name).toContain(step)
    // The sentence that says each step's effort rules no longer carves out the intent agent as fixed.
    for (const [name, text] of [
      ['board skill', read(skillDir, 'board.md')],
      ['AGENTS.md', read(root, 'AGENTS.md')],
    ] as const)
      expect(flat(text), name).toContain(
        "the intent agent too, at the effort its own step gives, `auto` by default in every preset, which follows the ticket's complexity)",
      )
  })

  it('keeps the needs-browser rule in the ticket agent for every workflow, and out of the preview step (C3)', async () => {
    const agent = flat(review('agents/todo-review-ticket.md'))
    const rule =
      'with `BROWSER=no` and a UI change, do everything else, leave the ticket in progress with its summary saying where you stopped, and return `STATUS: needs-browser`'
    expect(agent).toContain(rule)
    expect(agent).toContain('with or without a preview step in the workflow')
    // The rule sits in the always-on contract, not in a step procedure.
    const contract = flat(agent.slice(agent.indexOf('## The contract: proof, not claims')))
    expect(contract).toContain(rule)
    // The preview step only points at it, so a workflow with the step off still has the rule.
    const on = flat(await workflowText('standard', 'mid'))
    const { renderWorkflowText } = await import('./workflow')
    const offText = flat(
      renderWorkflowText(resolveWorkflow('standard', { steps: { preview: { enabled: false } } }, 'mid'), {
        source: 'project',
        projectPreset: 'standard',
        ticketId: null,
      }),
    )
    expect(on).toContain('your always-on `needs-browser` rule applies')
    expect(on).not.toContain('return `STATUS: needs-browser`')
    expect(offText).not.toContain('needs-browser')
  })

  it('keeps the experience and root-cause rules and the summary sections in the ticket agent contract', () => {
    const agent = flat(review('agents/todo-review-ticket.md'))
    const contract = agent.slice(agent.indexOf('## The contract: proof, not claims'))
    expect(contract).toContain('8. **Build an experience, not the example.**')
    expect(contract).toContain('9. **Find the cause, then its siblings.**')
    expect(contract).toContain('"Why it happened"')
    expect(contract).toContain('"Close cases checked"')
  })

  it('has the orchestrator and the hand-off require screenshots of a UI change only where there is a preview step or the review took some (C3)', async () => {
    const orchestrator = flat(review('skills/todo-review/SKILL.md'))
    expect(orchestrator).toContain(
      'has screenshots in its attachments when the change has a UI and the workflow lists the preview step or the review produced screenshots',
    )
    expect(orchestrator).toContain(
      "with the preview turned off, the screenshots are the review's own, `shots/`, and the summary says the preview was turned off on the Workflow page; none are required when the review took none",
    )
    const rule =
      "With the preview turned off, the screenshots of a UI change are the review's own (`shots/`, the verify phase), required only where the review took them, and the summary says the preview was turned off on the Workflow page."
    for (const [name, text] of Object.entries(await boardSkills())) expect(flat(text), name).toContain(rule)
    expect(flat(read(root, 'AGENTS.md'))).toContain(rule)
    expect(flat(review('agents/todo-review-ticket.md'))).toContain(
      "the review's own run (`shots/`, the verify phase) where the preview is turned off",
    )
  })
})

describe('a step runs the Team agent the workflow names (B9, B11, B14)', () => {
  const render = async (
    tweak: object | undefined,
    team: string[],
    preset: 'standard' | 'maximum' = 'standard',
  ) => {
    const { renderWorkflowText } = await import('./workflow')
    return renderWorkflowText(resolveWorkflow(preset, tweak, 'mid', team), {
      source: 'project',
      projectPreset: preset,
      ticketId: null,
    })
  }
  const stepFiles = fs
    .readdirSync(path.join(skillDir, 'workflow'))
    .filter((f) => f.endsWith('.md'))
    .map((f) => [f, read(skillDir, 'workflow', f)] as const)

  it('has no step procedure name a role agent as the fixed one to brief with (B9)', () => {
    for (const [file, text] of stepFiles) {
      expect(flat(text), file).not.toMatch(/\*\*(spec|builder)\*\* agent's `instructions`/)
      expect(flat(text), file).not.toMatch(/`as: (spec|builder)`/)
    }
    for (const file of ['spec.md', 'spec2.md', 'build.md', 'tests.md']) {
      const text = flat(read(skillDir, 'workflow', file))
      expect(text, file).toMatch(/Team agent it names|agent this step names|Agent line/)
    }
  })

  it("serves a step bound to a Team agent with that agent to brief and none of the role's instructions (B9)", async () => {
    const text = flat(await render({ agents: { build: 'acme-dev' } }, ['acme-dev', 'builder']))
    expect(text).toContain('## 3. Build [locked] - Team agent `acme-dev` (role `builder`)')
    expect(text).toContain(
      "brief its subagent with the instructions of `acme-dev` (`get_project` -> `agents`), the project's `instructions` and the ticket's context",
    )
    expect(text).toContain(
      "Start a subagent briefed as this step's Agent line says (the Team agent it names, with that agent's `instructions` from `get_project`)",
    )
    // The only sentence that names the builder agent's instructions is the fix pass's, which has its own line.
    expect(text).not.toMatch(/the \*\*builder\*\* agent's `instructions`/)
    expect(text).toContain("run by the agent the review's `Between rounds` line names for it")
  })

  it('serves a built-in role, and a pick the Team lost, with the role it falls back to (B9)', async () => {
    const builtIn = flat(await render(undefined, []))
    expect(builtIn).toContain(
      'the Team has no agent named `builder`, so this runs as the built-in `builder` role',
    )
    expect(builtIn).toContain(
      'The human can add the role to the Team or pick another Team agent for it on the Workflow page.',
    )
    const gone = flat(await render({ agents: { build: 'acme-dev' } }, ['builder']))
    expect(gone).toContain(
      '## 3. Build [locked] - Team agent `builder` [picked `acme-dev` is not in the Team]',
    )
    expect(gone).toContain(
      "The workflow names `acme-dev` for it, but the project's Team has no agent of that name (deleted or renamed), so it runs as if none were picked.",
    )
  })

  it('keeps the intent agent blind whichever Team agent runs it (B9)', async () => {
    const text = flat(await render({ agents: { intent: 'acme-dev' } }, ['acme-dev']))
    expect(text).toContain(
      "brief its subagent with the instructions of `acme-dev` (`get_project` -> `agents`) and, besides them, only what the intent step lists: the human's own words and the result",
    )
    expect(text).toContain('Brief it with only two things besides them')
    expect(text).toContain("Never give it the builder's plan, the spec, the review's findings")
  })

  it('has spans, run reports and agentName named by the role, never by the picked agent (B11)', async () => {
    const text = flat(
      await render(
        { agents: { 'review.hunt-a': 'sec-hunter', 'review.hunt-b': 'sec-hunter', spec: 'acme-dev' } },
        ['sec-hunter', 'acme-dev'],
      ),
    )
    expect(text).toContain(
      'Name its span, its run report and its `agentName` by the role `spec`, never by `acme-dev`',
    )
    expect(text).toContain(
      "A phase's span, run report and `agentName` carry its role (its token in `phases=`, `hunt` for every hunt and the reviewer; `intent`), never the Team agent's name",
    )
    expect(text).toContain(
      'phases=spec,env,verify,hunt,hunt,refute agents=spec,env,verify,sec-hunter,sec-hunter,refute effort',
    )
    // The review step and the feature-review skill say the same, so the phase agents it starts follow.
    expect(flat(read(skillDir, 'workflow', 'review.md'))).toContain(
      "carry its role, never the Team agent's name",
    )
    const skill = flat(review('skills/feature-review/SKILL.md'))
    expect(skill).toContain('| `agents=<list>` | the Team agent that briefs each phase of `phases=`')
    expect(skill).toContain("run reports and `agentName` still carry the phase's own name")
  })

  it('says "never by" only of a name that differs from the role, for every preset and complexity (B11)', async () => {
    const { renderWorkflowText } = await import('./workflow')
    const roles = ['spec', 'builder', 'runner', 'env', 'verify', 'hunt', 'refute', 'merge', 'intent']
    const teams: [string, string[], Record<string, string> | undefined][] = [
      ['no Team', [], undefined],
      ['role agents', roles, undefined],
      [
        'a pick of another name',
        [...roles, 'acme-dev'],
        { spec: 'acme-dev', build: 'acme-dev', 'review.hunt-a': 'acme-dev', 'review.hunt-b': 'acme-dev' },
      ],
    ]
    let picked = 0
    for (const preset of WORKFLOW_PRESETS)
      for (const complexity of COMPLEXITIES)
        for (const [label, team, agents] of teams) {
          const w = resolveWorkflow(preset, agents && { agents }, complexity, team)
          const text = renderWorkflowText(w, { source: 'project', projectPreset: preset, ticketId: null })
          const at = `${preset}/${complexity}/${label}`
          for (const line of text.split('\n')) {
            const m = /by the role `([^`]+)`,? ?(?:never by `([^`]+)`)?/.exec(line)
            if (m?.[2]) {
              expect(m[2].toLowerCase(), `${at}: ${line.slice(0, 160)}`).not.toBe(m[1])
              picked++
            }
          }
          if (agents && !w.steps.every((x) => x.skipped || x.teamAgent?.source !== 'picked'))
            expect(text, at).toMatch(/by the role `[a-z]+`, never by `acme-dev`:/)
          if (team.length > 0 && !agents) expect(text, at).not.toContain('never by')
          // The role is also the agent's name: the line says so, and posts as the agent.
          if (team === roles)
            expect(text, at).toContain(
              "by the role `builder` (which is also the agent's name): the board counts this step's runs by role.",
            )
        }
    expect(picked).toBeGreaterThan(0)
  })

  it("posts a fix pass as the agent the Between rounds line names, never as the Build step's agent (B9)", async () => {
    const { renderWorkflowText } = await import('./workflow')
    const ctx = { source: 'project', projectPreset: 'standard', ticketId: null } as const
    const asBuild = 'Post its summary `as` the agent this step names (the Agent line).'
    const asFix =
      "except a fix pass (after a review round or after an intent return): that summary goes `as` the agent the review's `Between rounds` line names for the fix pass, with no `as` when that line names a built-in agent"
    const team = ['acme-dev', 'frh-fixer', 'builder']
    let withFix = 0
    for (const preset of WORKFLOW_PRESETS)
      for (const complexity of COMPLEXITIES) {
        const at = `${preset}/${complexity}`
        const picks = { agents: { build: 'acme-dev', 'review.fix': 'frh-fixer' } }
        for (const [label, tweak, names] of [
          ['build and fix bound apart', picks, 'Team agent `frh-fixer`'],
          ['unbound', undefined, 'Team agent `builder`'],
        ] as const) {
          const w = resolveWorkflow(preset, tweak, complexity, team)
          const text = flat(renderWorkflowText(w, { ...ctx, projectPreset: preset }))
          const hasFix = w.steps.some(
            (s) => !s.skipped && s.review?.between.some((b) => /fix/i.test(b.label)),
          )
          const build = w.steps.find((s) => s.id === 'build' && !s.skipped)
          if (!build) continue
          const from = text.indexOf('Start a subagent briefed as')
          const section = text.slice(from, text.indexOf(' ## ', from))
          if (hasFix) {
            withFix++
            // The fix pass has its own post name, the Between rounds line's agent, and the Build agent's name is not it.
            expect(section, `${at}/${label}`).toContain(asFix)
            expect(section, `${at}/${label}`).not.toContain(asBuild)
            expect(text, `${at}/${label}`).toContain(`Between rounds: fix pass (${names}`)
          } else {
            // No review, so no Between rounds line: a later round is a gate return, run by the Build step's agent.
            expect(section, `${at}/${label}`).toContain(asBuild)
            expect(section, `${at}/${label}`).not.toContain('Between rounds')
          }
        }
      }
    expect(withFix).toBeGreaterThan(0)
  })

  it('posts every pass as the agent that runs it: the round-end intent check, the intent step and a fix pass (B9)', async () => {
    const { renderWorkflowText } = await import('./workflow')
    const ctx = { source: 'project', projectPreset: 'standard', ticketId: null } as const
    const team = ['acme-dev', 'frh-fixer', 'acme-int', 'frh-int', 'builder', 'intent']
    const picks = {
      agents: {
        build: 'acme-dev',
        'review.fix': 'frh-fixer',
        intent: 'acme-int',
        'review.intent': 'frh-int',
      },
    }
    const sectionOf = (text: string, title: string) =>
      text.match(new RegExp(`## \\d+\\. ${title}.*?(?= ## \\d+\\. |$)`))?.[0] ?? null
    const roundEnd =
      "the review's round-end intent check is run and posted by the agent the review's `intent` phase line names, not by this one"
    const fixPass =
      "a fix pass (after a review round or after an intent return) is run and posted by the agent the review's `Between rounds` line names, not by this one"
    let roundEndRuns = 0
    let fixRuns = 0
    for (const preset of WORKFLOW_PRESETS)
      for (const complexity of COMPLEXITIES)
        for (const [label, tweak, names] of [
          [
            'picks apart',
            picks,
            { intent: 'frh-int', fix: 'frh-fixer', stepIntent: 'acme-int', build: 'acme-dev' },
          ],
          [
            'unbound',
            undefined,
            { intent: 'intent', fix: 'builder', stepIntent: 'intent', build: 'builder' },
          ],
        ] as const) {
          const at = `${preset}/${complexity}/${label}`
          const w = resolveWorkflow(preset, tweak, complexity, team)
          const text = flat(renderWorkflowText(w, { ...ctx, projectPreset: preset }))
          const reviewStep = w.steps.find((s) => s.id === 'review' && !s.skipped)
          const roundEndPhase = reviewStep?.review?.phases.some((p) => p.id === 'review.intent') ?? false
          const build = sectionOf(text, 'Build')
          const intent = sectionOf(text, 'Intent check')
          const review = sectionOf(text, 'Review')

          if (build) {
            // The Build step's Agent line posts only its own run; a fix pass is the Between rounds agent's, posted as it.
            const line = build.match(/Agent: .*?(?= Hand-off: )/)?.[0] ?? ''
            if (reviewStep) {
              fixRuns++
              expect(line, at).toContain(fixPass)
              expect(build, at).toContain(
                "except a fix pass (after a review round or after an intent return): that summary goes `as` the agent the review's `Between rounds` line names",
              )
              expect(review, at).toContain(`Between rounds: fix pass (Team agent \`${names.fix}\``)
            } else {
              expect(line, at).not.toContain('Between rounds')
              expect(build, at).not.toContain('Between rounds')
            }
          }

          if (intent) {
            const line = intent.match(/Agent: .*?(?= Hand-off: )/)?.[0] ?? ''
            // The step's own run is posted as the Intent step's agent.
            expect(line, at).toContain(`as: ${names.stepIntent}\``)
            if (roundEndPhase) {
              roundEndRuns++
              // The round-end check is run by the agent its phase line names, and every sentence that posts it says so.
              expect(review, at).toContain(`Intent check - Team agent \`${names.intent}\``)
              expect(line, at).toContain(roundEnd)
              expect(intent, at).toContain(
                "the round-end check of a review that has one is run and posted by the agent the review's `intent` phase line names, not as this step's agent",
              )
              expect(review, at).toContain(
                "by the agent the review's `intent` phase line names, and post it `as` that agent, none for a built-in one",
              )
            } else {
              expect(line, at).not.toContain(roundEnd)
              expect(intent, at).not.toContain('round-end check')
            }
            // An intent return's fix pass is run and posted by the Between rounds agent, or the Build agent with no review.
            expect(intent, at).toContain(
              reviewStep
                ? "(that fix pass is run and posted by the agent the review's `Between rounds` line names)"
                : 'back to the builder with the intent check',
            )
            if (!reviewStep) expect(intent, at).not.toContain('Between rounds')
          }
        }
    expect(roundEndRuns).toBeGreaterThan(0)
    expect(fixRuns).toBeGreaterThan(0)
  })

  it("names a step's agent by the Team agent the workflow names, never by a fixed agent name (B9)", async () => {
    // The intent and hunt agents are the step's pick: by default the agent named like the role, else the built-in.
    const fixed = [
      /the project's `(intent|hunt|spec|builder|runner|env|verify|refute|merge)` agent/,
      /project's `(intent|hunt|spec|builder|runner|env|verify|refute|merge)` agent/,
      // The bold role label too: "the project's **intent** agent" names a fixed agent, not the step's Team agent.
      /project's \*\*(intent|hunt|spec|builder|runner|env|verify|refute|merge)\*\*/,
      /The subagents are the project's `spec`/,
    ]
    const texts: Record<string, string> = {
      ...(await servedTexts()),
      'feature-review-intent.md': review('agents/feature-review-intent.md'),
      'feature-review-hunt.md': review('agents/feature-review-hunt.md'),
    }
    for (const file of fs.readdirSync(path.join(skillDir, 'workflow')))
      texts[`workflow/${file}`] = read(skillDir, 'workflow', file)
    for (const [file, text] of Object.entries(texts))
      for (const bad of fixed) expect(flat(text), `${file} ${bad}`).not.toMatch(bad)
    expect(flat(review('agents/todo-review-ticket.md'))).toContain(
      "The intent agent (the Team agent the intent step names in the project's workflow, `get_workflow`: by default the project's agent named `intent`, else the built-in `feature-review-intent`)",
    )
    expect(flat(review('skills/feature-review/SKILL.md'))).toContain(
      "It runs the Team agent the intent step names in the project's workflow (`get_workflow`; by default the project's agent named `intent`, else the built-in `feature-review-intent`)",
    )
  })

  it("has a review of a ticket with no phases= take the workflow's agents= too, an explicit agents= still winning (C1)", async () => {
    const skill = flat(review('skills/feature-review/SKILL.md'))
    expect(skill).toContain(
      "the `phases=` its review step gives for this run, and the `agents=` it prints with them for the same run (the human's Team picks for the review phases)",
    )
    expect(skill).toContain('An `agents=` given in the call still wins.')
    expect(skill).toContain(
      "on a board ticket with no `phases=`: the `agents=` the ticket's workflow gives with its plan",
    )
    expect(skill).toContain(
      "(an `agents=` given in the call, else the one the ticket's workflow gave with the plan, **The plan** rule 2)",
    )
    const queue = flat(review('skills/review-queue/SKILL.md'))
    expect(queue).toContain(
      "The runner reads both `phases=` and `agents=` of the ticket's workflow from `get_workflow` (it prints them together per run), so the human's Team picks for the review phases apply here too.",
    )
    expect(queue).toContain("pass `agents=` only to override the workflow's picks")
    // The workflow prints both for the run, so there is something to read.
    expect(flat(await workflowText('standard', 'mid'))).toMatch(/phases=\S+ agents=\S+ effort=/)
  })

  it('serves the review step as the skill the ticket agent runs itself, with no Team agent of its own (C2)', async () => {
    for (const preset of WORKFLOW_PRESETS.filter((p) => WORKFLOW_PRESET_DEFS[p].steps.includes('review')))
      for (const complexity of ['mid', 'high', 'max']) {
        const text = await workflowText(preset, complexity)
        const at = `${preset}/${complexity}`
        const heading = text.split('\n').find((l) => /^## \d+\. Review - /.test(l))
        expect(heading, at).toMatch(/^## \d+\. Review - agent \/feature-review(, effort \w+)?$/)
        const section = text.slice(text.indexOf(heading!), text.indexOf('\n## ', text.indexOf(heading!)))
        expect(section, at).not.toContain('Agent: ')
        expect(section, at).not.toMatch(/run by (built-in|Team agent)/)
      }
    for (const file of ['AGENTS.md', 'board.md'])
      expect(flat(file === 'AGENTS.md' ? read(root, file) : read(skillDir, file)), file).toContain(
        'The review step names none: you run it through the /feature-review Skill in your own session, and its phases name their own Team agents.',
      )
  })

  it("has the board skill, AGENTS.md and the MCP text say where a step's instructions come from (B14)", async () => {
    const sentence =
      "Each step that runs an agent names the **Team agent** that runs it (the human's pick on the Workflow page, else the Team agent named like the step's role, else the built-in role)"
    expect(flat(read(skillDir, 'board.md'))).toContain(sentence)
    expect(flat(read(root, 'AGENTS.md'))).toContain(sentence)
    const { handleMcp } = await import('./mcp')
    const res = await handleMcp(
      new Request('http://localhost/api/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: 'Bearer gate_test',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
      }),
      'claude',
    )
    const tools = ((await res.json()) as { result: { tools: { name: string; description: string }[] } })
      .result.tools
    const init = await handleMcp(
      new Request('http://localhost/api/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: 'Bearer gate_test',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 't', version: '1' },
          },
        }),
      }),
      'claude',
    )
    const instructions = ((await init.json()) as { result: { instructions: string } }).result.instructions
    expect(instructions).toContain(
      "the project's workflow (get_workflow) names the Team agent that runs it: the human's pick on the Workflow page",
    )
    expect(instructions).toContain("never by that agent's name")
    const text = tools.map((t) => t.description).join('\n')
    expect(text).not.toContain('edited.instructions')
    expect(text).not.toContain('the human wrote it')
    expect(tools.find((t) => t.name === 'get_workflow')!.description).toContain(
      'teamAgent ({name, source, picked, missing}',
    )
  })
})

describe('questions are asked at the spec step only', () => {
  const workflowFile = (name: string) => flat(read(skillDir, 'workflow', name))
  const reviewProcedures = {
    'review.md': workflowFile('review.md'),
    'review.thorough.md': workflowFile('review.thorough.md'),
    'review.maximum.md': workflowFile('review.maximum.md'),
    'review.light.md': workflowFile('review.light.md'),
    'intent.md': workflowFile('intent.md'),
    'gate.md': workflowFile('gate.md'),
    'feature-review SKILL.md': flat(review('skills/feature-review/SKILL.md')),
    'feature-review-intent.md': flat(review('agents/feature-review-intent.md')),
    'feature-review-refute.md': flat(review('agents/feature-review-refute.md')),
    'feature-review-spec.md': flat(review('agents/feature-review-spec.md')),
    'todo-review-ticket.md': flat(review('agents/todo-review-ticket.md')),
  }

  it('the MCP instructions say the build and the spec step are the only steps that ask', async () => {
    const { handleMcp } = await import('./mcp')
    const init = await handleMcp(
      new Request('http://localhost/api/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: 'Bearer gate_test',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 't', version: '1' },
          },
        }),
      }),
      'claude',
    )
    const instructions = ((await init.json()) as { result: { instructions: string } }).result.instructions
    expect(instructions).toContain('in the spec step or the build only')
    expect(instructions).toContain('review, its fix passes and the intent check never ask')
  })

  it('the ticket agent posts every card of a step before it blocks the ticket', () => {
    expect(reviewProcedures['todo-review-ticket.md']).toContain(
      'posts its one card, with every decisive question on it, before it moves the ticket',
    )
  })

  it('the spec step lists every two-readings point and undecided product choice, asks them all at once, and blocks only if there are any', async () => {
    const spec = workflowFile('spec.md')
    expect(spec).toContain('Ask the decisive questions here, all at once, before any build')
    expect(spec).toContain('two readings with visibly different results')
    expect(spec).toContain('undecided product choice')
    expect(spec).toContain('No card, no block')
    expect(workflowFile('spec2.md')).toContain('two readings with visibly different results')
    expect(workflowFile('spec2.md')).toContain("closest to the human's words")
    expect(flat(review('agents/feature-review-spec.md'))).toContain(
      'two readings with visibly different results',
    )
    const { DEFAULT_AGENTS } = await import('./defaultAgents')
    const specNext = flat(DEFAULT_AGENTS.find((a) => a.name === 'spec')!.delegation)
    expect(specNext).toContain('two readings with visibly different results')
    expect(specNext).toContain('all at once')
    expect(specNext).toContain("None → the intent check's plan run on the spec's readings")
    expect(await workflowText('standard', 'mid')).toContain('all at once')
    expect(flat(await workflowText('standard', 'mid'))).toContain(
      'except a product choice uncovered while building',
    )
    expect(flat(await workflowText('standard', 'low'))).toContain('A fix pass never asks')
  })

  it("the served spec agent takes its criteria from the human's words and the code, never from the author's text", () => {
    const spec = flat(review('agents/feature-review-spec.md'))
    const start = spec.indexOf('derived from a source you cite:')
    const end = spec.indexOf('tagged with the cheapest verification method')
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    const sources = spec.slice(start, end)
    expect(sources).toContain("`ticket` (a sentence of the human's words)")
    expect(sources).not.toMatch(/`author`|PR or commit text|commit message/)
    expect(spec).toContain(
      "The author's text (the PR body, commit messages) is context only, never a criterion source.",
    )
  })

  it('a ticket with no spec step asks its two-readings points and product choices before it writes any code, and a later product choice on a card', async () => {
    const build = workflowFile('build.md')
    expect(build).toContain('uncovered while building')
    expect(build).toContain('Readings I chose')
    expect(build).toContain('two readings with visibly different results')
    expect(flat(review('agents/todo-review-ticket.md'))).toContain('no spec step')
    expect(flat(read(skillDir, 'board.md'))).toContain('no spec step')
    expect(flat(await workflowText('standard', 'low'))).toContain('before it writes any code')
    expect(flat(await workflowText('standard', 'low'))).toContain('A fix pass never asks')
    const { DEFAULT_AGENTS } = await import('./defaultAgents')
    const builder = DEFAULT_AGENTS.find((a) => a.name === 'builder')!
    expect(flat(builder.instructions)).toContain('uncovered while building')
    expect(flat(builder.instructions)).toContain('Readings I chose')
    expect(flat(builder.delegation)).toContain('uncovered while building')
    expect(flat(builder.delegation)).toContain(
      'On a fix pass after a review round or an intent return it never asks',
    )
    expect(flat(builder.instructions)).toContain('On a fix pass')
    expect(flat(builder.instructions)).toContain('never asks')
    expect(flat(builder.instructions)).toContain('before it writes any code')
    expect(reviewProcedures['review.md']).toContain('A fix pass never asks')
  })

  it('each review phase agent says it never asks the human', () => {
    for (const phase of ['env', 'verify', 'hunt', 'merge', 'refute', 'runner', 'spec']) {
      expect(flat(review(`agents/feature-review-${phase}.md`)), phase).toContain('never asks the human')
    }
  })

  it("the intent agent accepts a result that matches any reading the human's words allow", () => {
    expect(flat(review('agents/feature-review-intent.md'))).toContain("any reading the human's words allow")
  })

  it('review, its fix passes, the intent check and the gate never ask, never post a card, and never offer keep going, ship as is or drop', () => {
    const forbidden = [
      'ship as is',
      'keep going or drop',
      'ask_decision` (keep going',
      'AskUserQuestion',
      'and asks the human',
      'asks the human with',
      'the human is asked',
      'the human decides',
    ]
    for (const [name, text] of Object.entries(reviewProcedures)) {
      for (const phrase of forbidden) expect(text, `${name}: ${phrase}`).not.toContain(phrase)
    }
    expect(reviewProcedures['review.md']).toContain('at any round')
    expect(reviewProcedures['review.md']).toContain('Nobody is asked about it.')
    expect(reviewProcedures['review.md']).toContain('ends the cycle, and it is not a survival')
    expect(reviewProcedures['review.md']).toContain(
      'whose only open items are criteria UNVERIFIED for a reason the escalation rules name',
    )
    expect(reviewProcedures['review.md']).toContain('The board accepts any review round, past 20 included')
  })

  it('accepts a round past 20 everywhere and nowhere tells a phase to cap it at 20', () => {
    const f = flat(review('skills/feature-review/SKILL.md'))
    expect(f).toContain('rounds past 20 are accepted everywhere, so never cap a round at 20')
    expect(f).not.toContain('passes 20 to its spans')
    expect(f).not.toContain('span round is 1 to 20')
    expect(flat(reviewProcedures['review.md'])).not.toContain('records its spans with round 20')
  })

  it('a late reading is recorded under Readings I chose: the summary and the intent check have the section', () => {
    expect(workflowFile('summary.md')).toContain('Readings I chose')
    const intent = workflowFile('intent.md')
    expect(intent).toContain('Readings I chose')
    expect(intent).not.toContain('both readings on the card')
    expect(intent).not.toContain('ask_decision` with both readings')
  })

  /** One step's section of the served workflow text, from its heading to the next step's. */
  const stepText = (text: string, title: string) => {
    const at = text.search(new RegExp(`^## \\d+\\. ${title}\\b`, 'm'))
    expect(at, title).toBeGreaterThan(-1)
    const next = text.indexOf('\n## ', at + 1)
    return text.slice(at, next === -1 ? undefined : next)
  }

  it('the gate and the intent check go back with no card and no cap, as the served steps say', async () => {
    const text = await workflowText('standard', 'mid')
    expect(stepText(text, 'Gate')).toContain('with no card and no cap')
    const intent = stepText(text, 'Intent check')
    expect(intent).toContain('no card')
    expect(intent).toContain('no cap')
  })

  it('the spec step is served as the last place a question is asked, bar a product choice found while building', async () => {
    expect(stepText(await workflowText('standard', 'mid'), 'Spec')).toContain(
      'Nothing is asked after this step except a product choice uncovered while building',
    )
  })
})

it('the live wait after a decision card is said in the board skill, the workflow, the spec agent and the ticket agent, in the same words', async () => {
  const { DEFAULT_AGENTS } = await import('./defaultAgents')
  const live =
    'After you post a decision card, an agent that can stay alive waits with `wait_for_answer` on the card for up to 30 minutes (the default window); an answer inside the window continues the same run at once; with no answer it ends its turn cleanly with the ticket blocked, and, when the project has a resume command or a resume template, the board resumes it when the human answers.'
  expect(flat(read(skillDir, 'board.md'))).toContain(live)
  expect(WORKFLOW_STEPS.spec.handoff).toContain(live)
  expect(DEFAULT_AGENTS.find((a) => a.name === 'spec')!.delegation).toContain(live)
  expect(flat(review('agents/todo-review-ticket.md'))).toContain(live)
  expect(live).toContain('a resume command or a resume template')
})

describe('hunts propose a patch per candidate, and the builder applies the surviving ones', () => {
  const hunt = () => flat(review('agents/feature-review-hunt.md'))
  const skill = () => flat(review('skills/feature-review/SKILL.md'))
  const template = () => flat(review('skills/feature-review/report-template.md'))
  const builderReport = () => flat(review('run-reports/builder.md'))
  const huntReport = () => flat(review('run-reports/hunt.md'))
  const defaultText = async (name: string, field: 'instructions' | 'delegation') => {
    const { DEFAULT_AGENTS } = await import('./defaultAgents')
    return flat(DEFAULT_AGENTS.find((a) => a.name === name)![field])
  }

  it('asks the hunt for one patch per candidate: a unified diff against the reviewed head, in the review folder, with a one-line note', async () => {
    for (const text of [hunt(), await defaultText('hunt', 'instructions')])
      for (const phrase of [
        'one patch per candidate',
        'unified diff against the reviewed head',
        'in the review folder',
        'one-line note',
      ])
        expect(text, phrase).toContain(phrase)
  })

  it('keeps the no-sensible-patch rules and the probe path rule in the hunt file (C8, C9)', () => {
    expect(hunt()).toContain('nothing else changes for it')
    expect(hunt()).toContain('Never guess a fix to fill the line')
    expect(hunt()).toContain('at a path git does not ignore')
  })

  it('has the hunt never modify the worktree, and a hunt that leaves it dirty fail its phase', () => {
    expect(hunt()).toContain('never modifies the worktree')
    expect(skill()).toContain('a hunt that leaves the worktree dirty fails its phase')
  })

  it('takes the worktree baseline after the env phase, at the start of Phase 2, and checks against it', () => {
    const statusBase = 'git -C WORKTREE status --porcelain --untracked-files=all > WORKDIR/00-status-base.txt'
    const diffBase = 'git -C WORKTREE diff HEAD --no-ext-diff > WORKDIR/00-diff-base.patch'
    const headBase = 'git -C WORKTREE rev-parse HEAD > WORKDIR/00-head-base.txt'
    const untrackedBase =
      '(cd WORKTREE && git ls-files --others --exclude-standard -z | xargs -0 -r git hash-object --no-filters) > WORKDIR/00-untracked-base.txt'
    expect(skill()).toContain(statusBase)
    expect(skill()).toContain(diffBase)
    expect(skill()).toContain(headBase)
    expect(skill()).toContain(untrackedBase)
    expect(skill()).toContain('after Phase 1b (the env phase) has finished')
    expect(skill()).toContain(
      'check the worktree against the four baseline files taken at the start of this phase',
    )
    expect(skill()).toContain("pathspec `':(exclude)<path>'`")
    expect(skill()).not.toContain('sha256sum')
    expect(skill()).not.toContain('00-status-setup.txt')
    // Position, not just presence: the baseline must sit in Phase 2, before the hunts are spawned (C2).
    const text = flat(skill())
    const phase2 = text.indexOf('## Phase 2:')
    const at = text.indexOf(statusBase, text.indexOf('## Phase 1b'))
    expect(phase2).toBeGreaterThan(text.indexOf('## Phase 1b'))
    expect(at).toBeGreaterThan(phase2)
    expect(at).toBeLessThan(text.indexOf('Spawn in a single message', phase2))
  })

  it('has the single-reviewer plan take the same baseline and check the worktree after its reviewer (C4)', () => {
    const text = flat(skill())
    const start = text.indexOf('**The single-reviewer plan (`phases=reviewer`).**')
    const end = text.indexOf('## Setup')
    const section = text.slice(start, end)
    expect(start).toBeGreaterThan(-1)
    expect(section).toContain('the same four baseline files as Phase 2')
    expect(section).toContain('a reviewer that leaves the worktree dirty fails its phase')
    // A server's own rewrite of a tracked file is restored before the check (C1).
    expect(section).toContain('git -C WORKTREE checkout -- <file>')
  })

  it('has a verify FAIL row carry the no-hunt-patch Patch line, and light texts match build.md (C3, C4)', () => {
    expect(skill()).toContain('none: verify FAIL row, no hunt patch')
    const light = read(skillDir, 'workflow', 'review.light.md')
    expect(light).toContain('reported as traced, not as a reproduced defect')
    expect(light).not.toContain('never as a defect')
    expect(light).not.toContain('its patch is dropped')
  })

  it('names the reviewed commit in the fix-pass brief and gives two-patch findings a rule (C4, C6)', () => {
    expect(read(skillDir, 'workflow', 'build.md')).toContain(
      'the reviewed commit (`Commit reviewed` in that `review.md`)',
    )
    expect(read(skillDir, 'workflow', 'build.md')).toContain('drop the other, with its why, in')
    expect(read(skillDir, 'workflow', 'build.md')).toContain('The finding has one outcome, not one per patch')
    expect(read(skillDir, 'workflow', 'build.md')).not.toContain('record the other as `discarded`')
    expect(read(skillDir, 'review', 'run-reports', 'builder.md')).toContain('reviewed commit from the brief')
  })

  it('renders the fix-pass brief with the patch clause and the round end only for a ticket that has a review', async () => {
    const { renderWorkflowText } = await import('./workflow')
    const ctx = { source: 'project', projectPreset: 'standard', ticketId: null } as const
    const patchClause = 'the patch each'
    const roundEnd = '`Round ended`'
    const briefOf = (text: string) => {
      const from = text.indexOf('On a later round')
      return text.slice(from, text.indexOf(' ## ', from))
    }
    const withReview = flat(renderWorkflowText(resolveWorkflow('standard', undefined, 'mid'), ctx))
    const noReview = flat(
      renderWorkflowText(resolveWorkflow('standard', { steps: { review: { enabled: false } } }, 'mid'), ctx),
    )
    expect(briefOf(withReview)).toContain(patchClause)
    expect(briefOf(withReview)).toContain(roundEnd)
    expect(briefOf(noReview)).not.toContain(patchClause)
    expect(briefOf(noReview)).not.toContain(roundEnd)
  })

  it('lets a candidate with no sensible patch say so with its reason, and nothing else changes for it', () => {
    expect(hunt()).toContain('- Patch: patches/<suffix>C<n>.patch')
    expect(hunt()).toContain('Patch: none: <reason>')
    expect(huntReport()).toContain('`patchesWritten`')
    expect(huntReport()).toContain('`patchNone`')
  })

  it('gives the built-in hunt step the patch folder in its Give it list, as the served text has it', async () => {
    const served = await defaultText('hunt', 'delegation')
    const giveIt = served.slice(served.indexOf('**Give it:**'), served.indexOf('**Returns:**'))
    expect(giveIt).toContain('the patch folder `WORKDIR/patches/`')
  })

  it('has the round’s verdict file link each finding to its patch, and record what the builder did with it', () => {
    expect(template().split('- Patch: `patches/<suffix>C<n>.patch` | none: <reason>').length - 1).toBe(2)
    expect(template()).toContain(
      '- Fix pass: pending (applied as proposed | adapted | written anew | discarded',
    )
    expect(skill()).toContain("Each finding's `Patch:` line is the path the hunt gave its patch")
  })

  it('has the fix pass start from the patches, record one outcome per finding with its why, and discard the rest', async () => {
    for (const preset of REVIEW_PRESETS) {
      const text = flat(await workflowText(preset, 'mid'))
      for (const phrase of [
        'Applying the patches (a fix pass)',
        '`applied as proposed`',
        '`adapted`',
        '`written anew`',
        '`discarded`',
        'discards the rest',
        'a hunk in code the finding did not touch is dropped first',
      ])
        expect(text, `${preset}: ${phrase}`).toContain(phrase)
    }
    expect(await defaultText('builder', 'instructions')).toContain('start each finding from its patch')
    expect(await defaultText('builder', 'instructions')).toContain('apply the first that passes its check')
    expect(builderReport()).toContain('`appliedAsProposed`, `adapted`, `writtenAnew` and `discarded`')
  })

  it('has the builder report time the first fix commit against the round end (fixPass.roundEndAt, firstFixCommitAt, latencyMs)', () => {
    for (const field of ['fixPass.roundEndAt', 'fixPass.firstFixCommitAt', 'fixPass.latencyMs'])
      expect(builderReport(), field).toContain(field)
    expect(builderReport()).toContain('--first-parent --no-merges --format=%cI <reviewed commit>..HEAD')
  })

  it('has the served texts, the skill, the agent files and the ticket agent say the same', async () => {
    const builders: Record<string, string> = {
      'DEFAULT builder': await defaultText('builder', 'instructions'),
      'todo-review-ticket.md': flat(review('agents/todo-review-ticket.md')),
    }
    const reviewers: Record<string, string> = {
      'feature-review SKILL.md': skill(),
      'feature-review-hunt.md': hunt(),
      'DEFAULT hunt': await defaultText('hunt', 'instructions'),
    }
    for (const preset of REVIEW_PRESETS) {
      const text = flat(await workflowText(preset, 'mid'))
      builders[`build step (${preset})`] = text
      reviewers[`review step (${preset})`] = text
    }
    const builderPhrases = ['applied as proposed', 'adapted', 'written anew', 'discards the rest']
    const reviewerPhrases = ['one patch per candidate', 'never modifies the worktree']
    for (const [name, text] of Object.entries(builders))
      for (const phrase of builderPhrases) expect(text, `${name}: ${phrase}`).toContain(phrase)
    for (const [name, text] of Object.entries(reviewers))
      for (const phrase of reviewerPhrases) expect(text, `${name}: ${phrase}`).toContain(phrase)
    expect(builders['todo-review-ticket.md']).toContain('`Round ended`')
    expect(builders['todo-review-ticket.md']).toContain('(`Commit reviewed` in that `review.md`)')
    expect(builders['todo-review-ticket.md']).toContain(
      "on `does not match` the fix pass's brief carries those lines and, when the ticket has a review, the round's `Round ended` time and the reviewed commit (`Commit reviewed` in that `review.md`)",
    )
  })
})

describe('the early look and the browser probes for a ticket that touches UI or starts from the human’s words', () => {
  /** One step of a served workflow text, by its label, flattened; empty when the text has no such step. */
  const step = (text: string, label: string) =>
    flat(text.split(/^## \d+\. /m).find((part) => part.startsWith(`${label} `)) ?? '')
  const project = (preset: WorkflowPresetId, complexity: 'low' | 'mid', tweak: object) =>
    import('./workflow').then(({ renderWorkflowText }) =>
      renderWorkflowText(resolveWorkflow(preset, tweak, complexity), {
        source: 'project',
        projectPreset: preset,
        ticketId: null,
      }),
    )
  const PROBES = [
    '390 px width',
    'Long unbroken strings',
    'Dark mode',
    'Keyboard focus',
    'Slow or failed saves',
    "The golden rules' check",
  ]

  it('defines the two kinds of ticket once, in the claim step, and the later steps point at it', async () => {
    const text = await workflowText('standard', 'mid')
    const definition = "**An early-look ticket** is one that touches UI or starts from the human's own words."
    expect(flat(text).split(definition)).toHaveLength(2)
    const claim = step(text, 'Read and claim')
    expect(claim).toContain(definition)
    expect(claim).toContain(
      "It touches UI when the spec's Classification has `ui`, or, with no spec, when the diff changes what a browser renders",
    )
    expect(claim).toContain(
      "It starts from the human's own words when the human wrote it, or posted or replied on it before this claim",
    )
    expect(claim).toContain('not when an agent created it from its own finding')
    for (const label of ['Gate', 'Intent check'])
      expect(step(text, label), label).toContain("an early-look ticket (the claim step's item 5)")
  })

  it('starts the preview after the first gate and before round 1, and the preview step reuses it', async () => {
    for (const preset of REVIEW_PRESETS)
      for (const complexity of ['mid', 'high'] as const) {
        const text = await workflowText(preset, complexity)
        const at = `${preset}/${complexity}`
        expect(step(text, 'Gate'), at).toContain(
          "4. **The early look**, for an early-look ticket (the claim step's item 5): once, after the first gate passes and before review round 1 starts. Start the preview of this head now, as the preview step says (its one build of this head: the preview step finds it running and reuses it)",
        )
        const preview = step(text, 'Preview')
        expect(preview, at).toContain(
          'When the gate already started it for this head (the early look, after the first gate and before round 1: the gate step says when), it runs: reuse it and the browser script the early look prepared, take only the screenshots still missing and build nothing.',
        )
        expect(preview, at).toContain('never build the head twice for the preview')
      }
  })

  it('posts the preview and screenshots on Main as a plain "Direction OK?" post, never a decision card', async () => {
    for (const preset of REVIEW_PRESETS) {
      const gate = step(await workflowText(preset, 'mid'), 'Gate')
      expect(gate, preset).toContain(
        'Then post them on Main as a plain post, not a decision card (an open card, even with `block: false`, reads as waiting on the human for the whole review): `post_update` with `tab: main`, `progress: false` and the screenshots in `files`, whose body opens with "Direction OK?", says what changed, gives the preview link and says that a reply under this post changes the ask.',
      )
      expect(gate, preset).toContain(
        'Do not wait for an answer: the ticket stays in progress and round 1 starts at once.',
      )
      // An open card holds the ticket as waiting on the human, the merge and the pick-up.
      expect(gate, preset).not.toContain('Post on Main an `ask_decision`')
      expect(gate, preset).not.toContain('Looks right')
      expect(gate, preset).not.toContain('reply under this card')
    }
    // The ticket agent's own rule that every question blocks names this post as an exception.
    expect(flat(review('agents/todo-review-ticket.md'))).toContain(
      'A `request_archive` card, an `ask_decision` with `block: false`, or the gate\'s early-look "Direction OK?" post on Main, is not a question you wait on: the ticket stays where it is.',
    )
  })

  it('answers every unanswered human post on the ticket before the early look, so the post never stands in for an answer', async () => {
    for (const preset of REVIEW_PRESETS) {
      const gate = step(await workflowText(preset, 'mid'), 'Gate')
      const answer =
        'First answer under every post by the human on the ticket that no agent has replied to yet (a reply with the plan: `comment` with `replyTo`), so the early look never stands in for an answer.'
      expect(gate, preset).toContain(answer)
      expect(gate.indexOf(answer), preset).toBeLessThan(gate.indexOf('Then post them on Main'))
    }
  })

  it('has the board skill name the early-look post among the requests that do not block', async () => {
    for (const [name, text] of Object.entries(await boardSkills()))
      expect(flat(text), name).toContain(
        'The requests that say they do not block (a `request_archive` card, an `ask_decision` posted with `block: false`, or the gate\'s early-look "Direction OK?" post on Main) are not questions you wait on',
      )
  })

  it('reads the replies under the post before each next round and hands a changed ask to the fix pass and the intent check', async () => {
    const text = await workflowText('standard', 'mid')
    const gate = step(text, 'Gate')
    expect(gate).toContain(
      "Before each next round and before the hand-off, read every reply under the post: they are the human's words, like a decision answer.",
    )
    expect(gate).toContain(
      "A reply that changes the ask is handled before that round: it goes to the fix pass's brief as the human's words and to the intent check's brief",
    )
    expect(gate).toContain(
      "when no round follows, it gets a fix pass, the gate and the review step's fix check",
    )
    expect(step(text, 'Build')).toContain(
      'A reply under the early look\'s "Direction OK?" post that changes the ask goes in it first, as the human\'s words.',
    )
  })

  it('asks for no early preview or direction post with the preview off, nor for a ticket with no review', async () => {
    for (const preset of WORKFLOW_PRESETS) {
      const off = flat(await project(preset, 'mid', { steps: { preview: { enabled: false } } }))
      expect(off, preset).not.toContain('Direction OK?')
      expect(off, preset).not.toContain('Start the preview of this head now')
      expect(off, preset).not.toContain('needs-browser')
      expect(off, preset).not.toContain('the screenshots the gate took for the early look')
      const low = flat(await workflowText(preset, 'low'))
      expect(low, preset).not.toContain('Direction OK?')
      expect(low, preset).not.toContain('**The early look**')
      expect(low, preset).not.toContain('alongside review round 1')
    }
    // With the preview off the round-1 intent run still runs: on a UI ticket the ticket agent starts the
    // running app and hands the check the URL, the script and its screenshots.
    const standardOff = await project('standard', 'mid', { steps: { preview: { enabled: false } } })
    expect(step(standardOff, 'Gate')).toContain(
      'The preview step is turned off, so there is no preview and no direction post.',
    )
    expect(step(standardOff, 'Gate')).toContain(
      'On a UI ticket the ticket agent starts the running app from the worktree on a free port from `PORTS`',
    )
    expect(step(standardOff, 'Intent check')).not.toContain('only the diff at that head.')
    expect(step(standardOff, 'Intent check')).toContain(
      'On a UI early-look ticket the ticket agent starts the running app from the worktree on a free port from `PORTS`',
    )
  })

  it('runs the intent check alongside round 1 on the diff and the gate’s screenshots, and keeps the run before the hand-off', async () => {
    for (const preset of ['light', 'standard'] as const) {
      const text = await workflowText(preset, 'mid')
      const intent = step(text, 'Intent check')
      expect(intent, preset).toContain(
        "For an early-look ticket (the claim step's item 5) it also runs once alongside review round 1: start it as round 1 starts, on the head the first gate passed, briefed with the human's own words (below) and the diff at that head, the preview the gate started for the early look (its URL), the ready browser script (`WORKDIR/intent-drive.mjs`) and the screenshots the gate took. On a UI early-look ticket the check drives that preview at desktop and phone width, light and dark, and uses the feature once like any result run; without that drive the verdict is `not checked`, never `matches`, and you fix the handoff and rerun this run (not a builder return).",
      )
      expect(intent, preset).toContain("Its `does not match` lines go to the builder with round 1's findings")
      expect(intent, preset).toContain(
        'return as below, with no card and no cap, like any other `does not match`.',
      )
      expect(intent, preset).toContain(
        'The run after the last review round and before the hand-off still runs.',
      )
      expect(intent, preset).toMatch(
        /After the (?:last review round passes|gate and the evidence) and before every hand-off/,
      )
      expect(intent, preset).toContain(
        "Never give it the builder's plan, the spec, the review's findings or the options an agent put on a card: it must not inherit their reading.",
      )
      expect(step(text, 'Gate'), preset).toContain(
        "The intent step's round-1 run starts with it (that step says how).",
      )
      expect(step(text, 'Gate'), preset).toContain(
        'On a UI ticket also prepare the ready browser script the intent check drives, as the preview step describes (`WORKDIR/intent-drive.mjs`: desktop and phone width, light and dark, the feature once, `WORKDIR/intent-shots/`), and hand it with the preview URL and the screenshots to the intent check (that step says how).',
      )
    }
    // Thorough and Maximum check intent at the end of every round already: round 1's is the early one.
    for (const preset of ['thorough', 'maximum'] as const) {
      const text = await workflowText(preset, 'mid')
      expect(step(text, 'Intent check'), preset).toContain(
        "For an early-look ticket (the claim step's item 5), round 1's round-end intent check is its early check: no second run in round 1; on a UI ticket the drive above is required for it too (`not checked` is fixed and re-run, not a builder return).",
      )
      expect(flat(text), preset).not.toContain('alongside review round 1')
      expect(step(text, 'Gate'), preset).not.toContain('round-1 run')
    }
  })

  it('has the intent agent file name its run alongside round 1 and its inputs, and the round in its report', () => {
    const file = review('agents/feature-review-intent.md')
    expect(frontmatter(file, 'description')).toContain(
      "Runs at its workflow step's effort (auto by default in every preset, which follows the ticket's complexity: low for low, medium for mid and high, high for max) after the last review round and before every hand-off, on every ticket, alongside review round 1 for a ticket that touches UI or starts from the human's own words, and once on the plan after the spec before anything is built.",
    )
    const input = flat(file.split('## Input')[1]!.split('## Task')[0]!)
    expect(input).toContain(
      "A run alongside review round 1 (for a ticket that touches UI or starts from the human's own words) gets the human's words, the diff at the head the first gate passed, the running result (the preview the gate started for the early look when the preview step runs, or the app the ticket agent started from the worktree on a free port from `PORTS` with a copy of the data when no preview runs before the check), the ready browser script (`WORKDIR/intent-drive.mjs`) and the screenshots taken then: on a UI ticket it drives that running result at the four views and uses the feature once like any result run, and without that drive its verdict is `not checked`, never `matches`",
    )
    expect(input).toContain('the run before the hand-off gets the preview of the head being handed off')
    expect(input).toContain('Your report carries the round.')
    expect(flat(file)).toContain(
      '**Open the running result** at the URL you were given — the preview when there is one, or the app the ticket agent started from the worktree when the preview step is turned off or runs after this check',
    )
  })

  it('has the summary step carry each push-back’s evidence, never unconditional screenshots', async () => {
    for (const preset of REVIEW_PRESETS)
      for (const tweak of [{}, { steps: { preview: { enabled: false } } }]) {
        const text = await project(preset, 'mid', tweak)
        const summary = step(text, 'Summary')
        const at = `${preset}/${JSON.stringify(tweak)}`
        expect(summary, at).toContain(
          'each with its evidence: a screenshot on a UI result, a file line or excerpt otherwise',
        )
        expect(summary, at).not.toMatch(/each with (?:a|its) screenshot\b/i)
      }
  })

  it('has a round-1 hunt on a UI change drive a browser through the fixed probe list', () => {
    const file = review('agents/feature-review-hunt.md')
    const section = file.split('## Browser probes on a UI change')[1]!.split('\n## ')[0]!
    expect(flat(section)).toContain(
      'In round 1 (`ROUND` 1), when your sections include `ui` (a change that touches UI',
    )
    expect(flat(section)).toContain('the browser flag is `yes`')
    expect(flat(section)).toContain(
      'drive a browser against the changed pages, not only the code and unit probes',
    )
    // All six in one numbered list, in order.
    const list = [...section.matchAll(/^(\d)\. \*\*([^*]+)\*\*/gm)].map((m) => [m[1], m[2]])
    expect(list).toEqual(PROBES.map((name, i) => [String(i + 1), name]))
    expect(flat(section)).toContain(
      'A probe you could not run (the flag `no`, no base URL, the page unreachable) goes in your report with why, and `browser probes: not done` on a UI change is a gate return',
    )
    expect(flat(section)).toContain('use the **browser kit** the env phase named in `00-env.md`')
    expect(flat(file)).toContain('the round (`ROUND`)')
  })

  it('lets the single reviewer start the page for the round-1 browser probes on a UI change', async () => {
    const allowed =
      'in round 1 of a UI change with the browser flag `yes`, to run the browser probes on the changed pages'
    const light = flat(await workflowText('light', 'mid'))
    expect(light).toContain(
      `The reviewer starts a server only when reproducing a finding needs one or, ${allowed}, from the worktree, on a free port it picks, and stops it by its PID before it returns.`,
    )
    expect(flat(review('skills/feature-review/SKILL.md'))).toContain(
      `Starting a server is the reviewer's own call, only when reproducing a finding needs one or, ${allowed}: it starts it itself on a free port, from the worktree`,
    )
    const section = review('agents/feature-review-hunt.md')
      .split('## Browser probes on a UI change')[1]!
      .split('\n## ')[0]!
    expect(flat(section)).toContain(
      "the single reviewer's `00-env.md` starts no servers: you start the page for these probes from the worktree, on a free port, and stop it by its PID before you return",
    )
    expect(flat(section)).toContain(
      'in the single-reviewer plan, where no env phase ran, write that kit yourself in `WORKDIR/browser-kit.mjs`',
    )
    expect(flat(section)).toContain("with the page's URL as its base URL")
  })

  it('has the env phase start the app in round 1 of a UI change with the browser flag yes, so the hunts get a base URL', () => {
    const skill = flat(review('skills/feature-review/SKILL.md'))
    const phase = skill.split('## Phase 1b: Environment')[1]!.split('## Phase 2:')[0]!
    expect(phase).toContain('the browser flag')
    expect(phase).toContain(
      "no frontend when none uses `browser`, except in round 1 (`ROUND` 1) when the spec's Classification has `ui` and the browser flag is `yes`: then it also starts the app (and the frontend when `FRONTEND` is given), so `00-env.md` lists a base URL for the hunts' browser probes.",
    )
    expect(flat(review('agents/feature-review-env.md'))).toContain(
      "The exception: in round 1 (the prompt's `ROUND` is 1) when the spec's Classification has `ui` and the browser flag is `yes`, also start the app (and the frontend when `FRONTEND` is given), so `00-env.md` lists a base URL for the hunts' browser probes.",
    )
    // ROUND reaches every phase's prompt, the env agent's among them.
    expect(skill).toContain('the review round (`ROUND`, from `round=`, 1 when not given)')
  })

  it('gives the single reviewer the browser flag its round-1 probes depend on', () => {
    expect(flat(review('skills/feature-review/SKILL.md'))).toContain(
      'the round, the browser flag, `agentName` and its report template text inline among them',
    )
    expect(flat(review('skills/feature-review/SKILL.md'))).toContain(
      'in round 1 of a UI change with the browser flag `yes`, to run the browser probes on the changed pages',
    )
  })

  it('has the ui checklist and the hunt report template agree with the probe list', () => {
    const ui = flat(review('skills/feature-review/checklists.md').split('\n## ui\n')[1]!.split('\n## ')[0]!)
    expect(ui).toContain(
      'the hunt\'s fixed probe list (`feature-review-hunt.md`, "Browser probes on a UI change")',
    )
    for (const name of PROBES) expect(ui.toLowerCase(), name).toContain(name.toLowerCase())
    const template = flat(review('run-reports/hunt.md'))
    expect(template).toContain('- **probes** (`probes`): on a UI change, each of the fixed browser probes')
    for (const name of PROBES) expect(template.toLowerCase(), name).toContain(name.toLowerCase())
    expect(template).toContain(
      "whether it ran in a browser through the env phase's browser kit or not, and for each one not run, why",
    )
  })

  it('gives a UI ticket with no review a five-minute browser probe in the gate, and no review round', async () => {
    for (const preset of ['light', 'standard'] as const) {
      const text = await workflowText(preset, 'low')
      const gate = step(text, 'Gate')
      expect(gate, preset).toContain(
        "**A browser probe for a ticket that touches UI** (the claim step's item 5), in this gate, about five minutes and no more: on the changed pages, hover what reacts to hover, scroll each page to its end, check that sticky elements (headers, bars, toolbars) stay put and cover nothing, and repeat it all at 390 px width.",
      )
      expect(gate, preset).toContain('What it finds wrong goes back to the builder as a gate return.')
      expect(text, preset).toContain('- Review - skipped')
      expect(text, preset).not.toContain('phases=')
      // A ticket with a review gets the round-1 hunt's probes instead.
      expect(flat(await workflowText(preset, 'mid')), preset).not.toContain('about five minutes')
    }
    // With the preview off the probe runs against the app started from the worktree.
    const off = step(await project('standard', 'low', { steps: { preview: { enabled: false } } }), 'Gate')
    expect(off).toContain('Run it against the app started from the worktree on a free port from `PORTS`')
  })

  it('keeps probe scripts in the review folder for the next round, and keeps the worktree clean', () => {
    const hunt = flat(review('agents/feature-review-hunt.md'))
    expect(hunt).toContain('`WORKDIR/probes/` keeps probe scripts from one round to the next')
    expect(hunt).toContain('Look there first: rerun each script that fits the change at this head')
    expect(hunt).toContain('write new ones only for what they miss')
    expect(hunt).toContain('Save a copy of each probe worth rerunning')
    expect(hunt).toContain(
      'Probe files: only inside the worktree, only under your prefix, at a path git does not ignore',
    )
    expect(hunt).toContain(
      'the one exception to the rule after them (the copies you keep in `WORKDIR/probes/` stay)',
    )
    expect(hunt).toContain('`git -C WORKTREE status --porcelain` must show nothing of yours when you return.')
    expect(hunt).not.toContain(
      'Probe files: only inside the worktree, only under your prefix, deleted before you finish.',
    )
  })

  it('never deletes the kept probes between rounds: the setup that recreates the review folder keeps them', async () => {
    const skill = flat(review('skills/feature-review/SKILL.md'))
    const recreate = [...skill.matchAll(/recreate `WORKDIR`[^.]*/g)].map((m) => m[0])
    expect(recreate.length).toBeGreaterThan(0)
    for (const sentence of recreate) expect(sentence).toContain('keeping only its `WORKDIR/probes/` folder')
    expect(flat(review('agents/feature-review-hunt.md'))).toContain(
      "the review's setup keeps that folder when it recreates `WORKDIR`",
    )
    // Nothing else in the bundle or the served text removes it.
    const texts = [
      ...agents
        .reviewBundlePaths()
        .filter((p) => p.endsWith('.md'))
        .map((p) => flat(review(p))),
      flat(await workflowText('standard', 'mid')),
      flat(await workflowText('maximum', 'high')),
    ]
    for (const text of texts) expect(text).not.toMatch(/(rm|remove|delete)[^.]{0,40}probes\//i)
    expect(flat(await workflowText('standard', 'mid'))).toContain(
      "It names the review's kept probe scripts (`WORKDIR/probes/` of the review's own folder, not this ticket's), which the builder reruns on its fix.",
    )
  })

  it('has the claim step reproduce or measure a symptom on the human’s machine before any lanes, in every workflow', async () => {
    for (const preset of WORKFLOW_PRESETS.filter((p) => p !== 'content'))
      for (const complexity of COMPLEXITIES)
        expect(
          step(await workflowText(preset, complexity), 'Read and claim'),
          `${preset}/${complexity}`,
        ).toContain(
          "6. **A symptom on the human's machine** (slow, a device, a screen size): when the ticket reports one, reproduce or measure it on that machine first, or ask the human for the measurement, before you split the work into lanes or brief any builder.",
        )
  })

  it('names no ticket, host or private path in the bundle files it changed', () => {
    const banned = [
      new RegExp(`#${'\\d'}{3,}\\b`),
      new RegExp(`localhost:${'47'}100`),
      new RegExp(`/${'home'}/`),
    ]
    for (const file of [
      'agents/feature-review-hunt.md',
      'agents/feature-review-intent.md',
      'skills/feature-review/checklists.md',
      'run-reports/hunt.md',
    ])
      for (const pattern of banned) expect(review(file), `${file}: ${pattern}`).not.toMatch(pattern)
  })
})

describe('the golden rules are named wherever an agent is told how to build or review what a person sees', () => {
  // The board's default address, as AGENTS.md and the README write it; from parts, as this file names no host.
  const address = `http://localhost:${'47'}100`
  const step = (text: string, label: string) =>
    flat(text.split(/^## \d+\. /m).find((part) => part.startsWith(`${label} `)) ?? '')
  /** Where the skill is, as the first mention in each text says it; `board` is how that text names the board. */
  const where = (board = '<board>') =>
    "(the `golden-rules` skill: `golden-rules/SKILL.md` in your CLI's skills folder once installed " +
    '(`~/.claude/skills`, `~/.agents/skills` or `~/.config/opencode/skills`), ' +
    '`skills/golden-rules/SKILL.md` in the review bundle, or ' +
    `\`GET ${board}/api/agent-setup/golden-rules-skill\`)`
  /** The first mention of the rules in `text` says where the skill is. */
  const firstMentionSaysWhere = (text: string, name: string, board?: string) => {
    const at = flat(text).search(/golden rules?\b/i)
    expect(at, name).toBeGreaterThan(-1)
    const from = flat(text).slice(at)
    const mention = from.indexOf(where(board).replace('(the ', 'the ').replace(/\)$/, ''))
    expect(mention, name).toBeGreaterThan(-1)
    // In the sentence that first names them, not somewhere further down.
    expect(mention, name).toBeLessThan(80)
  }
  const defaultBuilder = async () => {
    const { DEFAULT_AGENTS } = await import('./defaultAgents')
    return DEFAULT_AGENTS.find((a) => a.name === 'builder')!.instructions
  }

  it('has the build step put them in the brief of a change a person sees, in every workflow that builds', async () => {
    for (const preset of WORKFLOW_PRESETS.filter((p) => p !== 'content'))
      for (const complexity of COMPLEXITIES) {
        const build = step(await workflowText(preset, complexity), 'Build')
        const name = `${preset}/${complexity}`
        expect(build, name).toContain(
          `**A change a person sees or uses** (a page, a component, a form, a flow, a message): the brief's Known also names the golden rules ${where()}.`,
        )
        expect(build, name).toContain(
          "The builder reads them before it designs and follows them, and its return also lists **Rules I bent** (the rule, where, why) and **Extras I added** (what it added beyond the ticket's words), each `none` when there is none.",
        )
      }
  })

  it("says the same in the default builder's rules, for a new project", async () => {
    const builder = await defaultBuilder()
    const rules = flat(builder.split('\n## Rules\n')[1]!.split('\n## ')[0]!)
    expect(rules).toContain(
      `- A change a person sees or uses (a page, a component, a form, a flow, a message) follows the golden rules ${where()}: read them before you design, and list **Rules I bent** (the rule, where, why) and **Extras I added** in your return, each \`none\` when there is none.`,
    )
    firstMentionSaysWhere(builder, 'the default builder')
  })

  it('has the review judge a UI change by them: the spec, the checklist, the hunt, verify and the intent check', () => {
    const spec = flat(review('agents/feature-review-spec.md'))
    expect(spec).toContain(
      `A change classified \`ui\` also gets, as acceptance criteria, the golden rules that apply to its surfaces ${where()}: source \`ticket\` when the ticket names that experience, else listed by rule number (\`GR-<n>\`) under the criteria as the project's standing rules. Each is tagged \`browser\`: it is verified in a browser, as its line or lines in "The check" table say (or the rule's own **Check** line); lines 4 and 15 are also answered from the diff (rules 16 and 19 are about the code).`,
    )
    const ui = flat(review('skills/feature-review/checklists.md').split('\n## ui\n')[1]!.split('\n## ')[0]!)
    expect(ui).toContain(
      `9. The change follows the golden rules ${where()}: each rule broken in what the change touched is a candidate named \`GR-<n>\`, with the page, the steps and what the person sees.`,
    )
    const probes = flat(
      review('agents/feature-review-hunt.md')
        .split('## Browser probes on a UI change')[1]!
        .split('\n## ')[0]!,
    )
    expect(probes).toContain(
      `6. **The golden rules' check**: walk "The check" table of the golden rules ${where()} on the changed pages, every line that applies to what the change touched; a line answered no is a candidate named by its rule, \`GR-<n>\`.`,
    )
    expect(flat(review('agents/feature-review-verify.md'))).toContain(
      `- A \`ui\` criterion that names a golden rule (\`GR-<n>\`; ${where().slice(1, -1)}) is run in a browser as its line or lines in "The check" table say (every rule has one; or as the rule's own **Check** line), on the pages the change touched: \`PASS (reproduced)\` only when the answer there is yes. Lines 4 and 15 are also answered from the diff: rules 16 and 19 are about the code (one home for the state, a check per behaviour).`,
    )
    // The lines those two texts point at are in the skill's table.
    const table = agents.goldenRulesSkill().split('\n## The check\n')[1]!
    expect(table).toMatch(/^\| 4 +\| .+ \| 4, 16 +\|$/m)
    expect(table).toMatch(/^\| 15 +\| .+ \| 19 +\|$/m)
    // The intent check is given nothing of the builder's: its inputs are the human's words, the result and the
    // output path. It notes the rules it sees broken, and a rule line is not by itself a `does not match`.
    const intent = flat(review('agents/feature-review-intent.md'))
    expect(intent).toContain(
      'the run before the hand-off gets the preview of the head being handed off (or the app the ticket agent started for the check), the browser script, and its screenshots. Your report carries the round. 3. Output path.',
    )
    expect(intent).toContain(
      "or the agents' posts and run reports. The orchestrator never passes them; if one reaches you, ignore it and say so.",
    )
    expect(intent).not.toContain('Rules I bent')
    expect(intent).toContain(
      `4. On a change that touches UI, the human's standing design rules are part of the human's words: the golden rules ${where()}, which the brief names with the human's words. After the asks and the \`unasked\` lines, note each rule the result visibly breaks in the part the ticket changed, one line each: \`rule: GR-<n> (<where, and what is seen>)\`. Like \`unasked\`, a rule line is not by itself a reason for \`does not match\`: it counts against an ask only when the ticket's own words ask for what the rule says, and that ask is then \`done differently\`.`,
    )
    const output = review('agents/feature-review-intent.md')
    const template = output.split('## Output')[1]!.split('```markdown')[1]!.split('```')[0]!
    expect(template).toContain(
      '\n## Unasked\n- <what was built that nobody asked for> | none\n\n## Rules\n- rule: GR-<n> (<where, and what is seen>) | none\n',
    )
    // The drive and the likely push-backs sit between the rules and the verdict, and the verdict carries not checked.
    expect(template.indexOf('## Drove')).toBeGreaterThan(template.indexOf('## Rules'))
    expect(template.indexOf('## Likely push-backs')).toBeGreaterThan(template.indexOf('## Drove'))
    expect(template.indexOf('## Verdict')).toBeGreaterThan(template.indexOf('## Likely push-backs'))
    expect(template).toContain('\n## Verdict\nmatches | does not match | not checked\n')
    expect(flat(review('agents/todo-review-ticket.md'))).toContain(
      `The briefs of a UI change (the builder's, the review's, the intent check's) name the golden rules ${where()}, as the workflow's steps say.`,
    )
    for (const file of [
      'agents/feature-review-spec.md',
      'skills/feature-review/checklists.md',
      'agents/feature-review-hunt.md',
      'agents/feature-review-verify.md',
      'agents/feature-review-intent.md',
      'agents/todo-review-ticket.md',
    ])
      firstMentionSaysWhere(review(file), file)
    // The table the hunt walks and the name a finding takes are the skill's own.
    const skill = agents.goldenRulesSkill()
    expect(skill).toContain('\n## The check\n')
    expect(skill).toContain('`GR-<number>`')
    expect(skill).toContain('- **Check:**')
  })

  it('has rule 21, help behind an info icon, with its line in The check and the rule count it implies', () => {
    const skill = agents.goldenRulesSkill()
    expect(skill).toContain('Twenty-seven rules')
    // The rule is numbered as its own ID; the table names it by that number.
    expect(skill).toContain('### 21. Help a person needs sits behind an info icon, not under the control')
    expect(skill).toContain(
      '### 25. An on or off state is its own control, never an option in another control',
    )
    expect(skill).toMatch(/^\| 21 +\| .+ \| 25 +\|$/m)
    expect(skill).toMatch(/^\| 17 +\| .+ \| 21 +\|$/m)
    expect(skill).toContain('### 22. A long list with filters shows its count the same way')
    expect(skill).toMatch(
      /^\| 18 +\| Does a filtered list show its count the same way, from the shared FilterCount\? +\| 22 +\|$/m,
    )
    // The icon is named for what it explains, focusable and shown by hover, Tab and tap: the rule's own words.
    const rule = skill.split('### 21. ')[1]!.split('\n## ')[0]!
    expect(rule).toContain('"i" icon')
    expect(rule).toContain('hover, on keyboard focus and on a tap')
    expect(rule).toContain('`InfoTip`')
    expect(rule).toContain('`aria-describedby`')
    // Each question in the table is numbered 1 to 23 once, none missing; they cover rules 1 to 27.
    const rows = [...skill.split('\n## The check\n')[1]!.matchAll(/^\| (\d+) +\|/gm)].map((m) => Number(m[1]))
    expect(rows).toEqual(Array.from({ length: rows.length }, (_, i) => i + 1))
    expect(rows.length).toBe(23)
  })

  it('has rule 27, every text earns its place, with its line in The check, and names the rules that win over it', () => {
    const skill = agents.goldenRulesSkill()
    expect(skill).toMatch(/^\| 23 +\| .+ \| 27 +\|$/m)
    // It sits after rule 26 and before the engineering rules.
    expect(skill.indexOf('### 26. ')).toBeLessThan(skill.indexOf('### 27. Every text earns its place'))
    expect(skill.indexOf('### 27. ')).toBeLessThan(skill.indexOf('## Engineering that keeps it reliable'))
    const rule = flat(skill.split('### 27. ')[1]!.split('\n## ')[0]!)
    for (const part of ['**Why:**', "**Don't:**", '**Check:**', '**In CrossBoard:**'])
      expect(rule, part).toContain(part)
    // What other rules keep on the screen, so that a cut never breaks them.
    const stays = rule.split('**What stays, by its own rule:**')[1]!.split('- **Why:**')[0]!
    for (const n of [5, 13, 22, 25]) expect(stays, String(n)).toContain(`(rule ${n})`)
    // An empty part may be left out: the rule on empty states says so too.
    expect(flat(skill.split('### 5. ')[1]!.split('\n### ')[0]!)).toContain('Rule 27 says when')
  })

  it('has rule 26, the motion language, with its line in The check, and rule 10 no longer says motion stops', () => {
    const skill = agents.goldenRulesSkill()
    expect(skill).toContain('### 26. Motion carries: one language, from the tokens')
    expect(skill).toMatch(/^\| 22 +\| .+ \| 26 +\|$/m)
    // It sits after rule 25 and before the engineering rules.
    expect(skill.indexOf('### 25. ')).toBeLessThan(skill.indexOf('### 26. '))
    expect(skill.indexOf('### 26. ')).toBeLessThan(skill.indexOf('## Engineering that keeps it reliable'))
    const rule = skill.split('### 26. ')[1]!.split('\n## ')[0]!
    // Only the folding panel's height is an exception to transform and opacity; the tab marker moves by transform.
    expect(rule).toContain("a folding panel's height")
    expect(rule).toContain('A tab marker moves by transform')
    expect(rule).not.toContain('size of the tab marker')
    // The tokens and when each is used.
    for (const token of [
      '`--motion-instant`',
      '`--motion-fast`',
      '`--motion-base`',
      '`--motion-slow`',
      '`--motion-stagger`',
      '`--motion-ease-enter`',
      '`--motion-ease-exit`',
      '`--motion-ease-move`',
      '`--motion-ease-standard`',
      '`--motion-ease-spring`',
      '`--motion-shift`',
      '`--motion-scale-from`',
      '`--motion-press`',
    ])
      expect(rule, token).toContain(token)
    // What the rule states, in its own words.
    for (const words of [
      'Arrive softly, leave quickly',
      'From where it was',
      'The spring is only for what was physically moved',
      'Only `transform` and `opacity` animate',
      'Motion never blocks input',
      'eight items at most',
      'Reduced motion is a variant, not an off switch',
      'A component never writes its own duration',
      'or curve',
      'nothing translates,',
      'takes a short fade',
      'still takes the click at its edge',
      'passes over',
      'fade in over `--motion-fast`, not `--motion-base`',
      'complete without the scripts',
    ])
      expect(rule, words).toContain(words)
    // In the form of the other rules, naming the real files.
    for (const part of ['- **Why:**', "- **Don't:**", '- **Check:**', '- **In CrossBoard:**'])
      expect(rule, part).toContain(part)
    for (const file of [
      '`src/styles/motion.css`',
      '`src/lib/motion.ts`',
      '`src/lib/motion.test.ts`',
      '`e2e/motion.spec.ts`',
    ])
      expect(rule, file).toContain(file)
    // Rule 10 points to it and keeps the reduced motion setting by name, without saying motion stops.
    const ten = skill.split('### 10. ')[1]!.split('\n### ')[0]!
    expect(ten).toContain('`prefers-reduced-motion`')
    expect(ten).toContain('follows the motion rule below')
    expect(ten).not.toContain('stops under')
  })

  it('has the intent step, the gate of a ticket with no review and the summary step name them', async () => {
    for (const preset of WORKFLOW_PRESETS.filter((p) => p !== 'content')) {
      const text = await workflowText(preset, 'mid')
      expect(step(text, 'Intent check'), preset).toContain(
        `- On a change that touches UI, the human's words include their standing design rules, the golden rules ${where()}: give where they are with the human's words. The check notes each rule the result visibly breaks in the part the ticket changed, one line each (\`rule: GR-<n>\`, with where and what is seen); a rule line is not a \`does not match\`. You compare its lines with the builder's **Rules I bent**, which you have and the check does not: a rule the builder listed goes into the summary as it is; one it did not list goes back to the builder like a gate return (fix it, or list it with its why), then the gate and this check again on the new head. Nothing is asked.`,
      )
      // The sentences that limit the brief give the check nothing of the builder's.
      expect(step(text, 'Intent check'), preset).toContain('Brief it with only two things besides them: ')
      expect(step(text, 'Intent check'), preset).toContain(
        'it must not inherit their reading. It returns one line per thing the human asked (`done as asked`,',
      )
      expect(flat(text), preset).toContain(
        `For a change a person sees or uses, built by the golden rules ${where()}, the summary also carries, right after Readings I chose, **Rules I bent** (each rule the change bent, the builder's and any the intent check noted, saying which the intent check found: the rule as \`GR-<n>\`, where, why) and **Extras I added** (what the cycle added beyond the human's words, for the human to keep or send back), each \`none\` when there is none.`,
      )
    }
    for (const preset of ['light', 'standard'] as const) {
      const gate = step(await workflowText(preset, 'low'), 'Gate')
      expect(gate, preset).toContain('**A browser probe for a ticket that touches UI**')
      expect(gate, preset).toContain(
        `Then walk "The check" of the golden rules ${where()} on the changed pages: a line answered no goes back naming its rule (\`GR-<n>\`), unless the builder's return lists it under **Rules I bent**. The walk is part of this probe and outside its time box: it takes what its lines take.`,
      )
    }
    for (const file of ['build.md', 'intent.md', 'gate.md', 'summary.md'])
      firstMentionSaysWhere(read(skillDir, 'workflow', file), file)
    const { DEFAULT_AGENTS } = await import('./defaultAgents')
    const note = flat(DEFAULT_AGENTS.find((a) => a.name === 'intent')!.delegation)
    expect(note).toContain('it must not inherit their reading. **Returns:**')
    expect(note).not.toContain('Rules I bent')
  })

  it("gives the intent check nothing of the builder's, in every text an agent is served", () => {
    // The check is briefed with the human's words and the result only: the orchestrator, which has the
    // builder's list, compares it with the rule lines the check returns. No sentence hands the check that list.
    const given = /intent[^.]*Rules I bent list|hand-off's Rules I bent list/i
    const under = (dir: string): string[] =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const file = path.join(dir, e.name)
        return e.isDirectory() ? under(file) : [file]
      })
    const files = [
      path.join(root, 'AGENTS.md'),
      path.join(import.meta.dirname, 'defaultAgents.ts'),
      path.join(import.meta.dirname, 'mcp.ts'),
      ...under(skillDir),
    ]
    expect(files.length).toBeGreaterThan(20)
    const found = files.flatMap((file) =>
      read(file)
        .replace(/\*\*/g, '')
        .split('\n')
        .flatMap((line, i) => (given.test(line) ? [`${path.relative(root, file)}:${i + 1}`] : [])),
    )
    expect(found).toEqual([])
    // The six sentences that say what the intent agent gets end at the result.
    const sentence =
      "except the intent agent: it gets only the human's own words and attachments (the instructions, every post and reply by the human, and the human's own answer on a decision card) and the result, never the spec, the plan, the review's findings or the options an agent put on a card, and it may not read the rest of the ticket's posts itself"
    const times = (file: string) => read(file).split(sentence).length - 1
    expect(times(path.join(root, 'AGENTS.md'))).toBe(3)
    expect(times(path.join(skillDir, 'board.md'))).toBe(2)
    expect(times(path.join(import.meta.dirname, 'mcp.ts'))).toBe(1)
  })

  it('has the board skill, on both transports and for every CLI, and AGENTS.md say what is built and reviewed by them', async () => {
    const sentence = (board: string) =>
      `Anything a person sees or uses (a page, a component, a form, a flow, a message) is built and reviewed by the golden rules ${where(board)}: read them before you design, name a broken one as \`GR-<n>\`, and list **Rules I bent** and **Extras I added** in the hand-off.`
    for (const client of ['claude', 'codex', 'opencode'])
      for (const transport of ['', '&transport=rest']) {
        const res = await asAgent(`/api/agent-setup/skill?client=${client}${transport}`)
        expect(res.status).toBe(200)
        const skill = await res.text()
        const working = flat(skill.slice(skill.indexOf('\n## 3. While working\n')))
        expect(working, `${client}${transport}`).toContain(sentence(address))
        firstMentionSaysWhere(skill, `${client}${transport}`, address)
      }
    const doc = read(root, 'AGENTS.md')
    expect(flat(doc)).toContain(sentence(address))
    firstMentionSaysWhere(doc, 'AGENTS.md', address)
    // Its own line beside the session skill's: the one the Connect an agent page shows for Claude Code.
    const { goldenRulesSkillInstall } = await import('#/lib/agents')
    const line = `\`${goldenRulesSkillInstall('claude', 'bash', address, '')}\``
    expect(doc).toContain(`\n${line}\n`)
    expect(doc.indexOf(line)).toBeGreaterThan(doc.indexOf('/api/agent-setup/session-skill'))
    expect(doc.indexOf(line)).toBeLessThan(doc.indexOf('\n## The rhythm\n'))
  })

  it('has the README give its install line and its route', async () => {
    const readme = read(root, 'README.md')
    const { goldenRulesSkillInstall } = await import('#/lib/agents')
    expect(readme).toContain(`\`${goldenRulesSkillInstall('claude', 'bash', address, '')}\``)
    expect(readme).toMatch(
      /^\| GET +\| `\/api\/agent-setup\/golden-rules-skill` +\| the golden rules skill \(`\/golden-rules`\)/m,
    )
    expect(flat(readme)).toContain(
      'the board skill, the session skill, the golden rules skill and the review bundle accept it',
    )
  })
})

/** Every served text the review carries: the skill bundle's markdown, and each workflow text as get_workflow serves it. */
async function reviewTexts() {
  const out: Record<string, string> = {}
  for (const file of fs.readdirSync(skillDir, { recursive: true }) as string[])
    if (file.endsWith('.md')) out[file] = read(skillDir, file)
  for (const preset of WORKFLOW_PRESETS)
    for (const complexity of [null, ...COMPLEXITIES])
      out[`get_workflow ${preset} ${complexity}`] = await workflowText(preset, complexity)
  return out
}

describe('the review texts: no repeated paragraph, one review folder root, no phase with nothing to do', () => {
  it('has no paragraph of 40 characters or more twice in one served text', async () => {
    const repeats: string[] = []
    for (const [name, text] of Object.entries(await reviewTexts())) {
      const seen = new Set<string>()
      for (const paragraph of text.split(/\n\s*\n/)) {
        const p = flat(paragraph).trim()
        if (p.length < 40) continue
        if (seen.has(p)) repeats.push(`${name}: ${p.slice(0, 80)}`)
        seen.add(p)
      }
    }
    expect(repeats).toEqual([])
  })

  it('has the claim step read the project’s notes, read an overflowing ticket short, and move a claim out of a non-active stage', async () => {
    const text = flat(await workflowText('light', null))
    expect(text).toContain('its `notes` hold the facts every run of this repo needs')
    expect(text).toContain('`get_ticket` and `short: true`')
    expect(text).toContain('`bug_found` stage takes it when the project has no work stage')
  })

  it('passes the review folder root and this run’s folder to each ticket agent, the todo-review skill’s brief', () => {
    const brief = flat(review('skills/todo-review/SKILL.md'))
    expect(brief).toContain('`QUEUE` and `RUN` (the ticket agent takes its test slots from `QUEUE/locks/`)')
  })

  it('names the review folder root through QUEUE only: no other folder form, and every literal feature-review path sits on a QUEUE line', async () => {
    const offenders: string[] = []
    for (const [name, text] of Object.entries(await reviewTexts())) {
      for (const line of text.split('\n')) {
        if (/(?<!skills\/)feature-review\//.test(line) && !line.includes('QUEUE'))
          offenders.push(`${name}: ${line.trim()}`)
        if (/(queue|todo)-<|-review-(first|second)\//.test(line)) offenders.push(`${name}: ${line.trim()}`)
      }
    }
    expect(offenders).toEqual([])
    // The one definition: the ticket agent names QUEUE as the root its inputs come from.
    expect(review('agents/todo-review-ticket.md')).toContain('`QUEUE` (the review folder root')
    expect(flat(review('skills/feature-review/SKILL.md'))).toContain('`queue=<path>`')
    expect(flat(await workflowText('standard', 'high'))).toContain('queue=<QUEUE>')
  })

  it('has the refute with no candidate not started, and recorded as "no candidates", in the skill and the seeded agent', async () => {
    const skillText = flat(review('skills/feature-review/SKILL.md'))
    expect(skillText).toContain('When it has none, no refute agent is started')
    expect(skillText).toContain('`no candidates`')
    expect(skillText).not.toContain('refute always runs')
    const { DEFAULT_AGENTS } = await import('./defaultAgents')
    const refute = DEFAULT_AGENTS.find((a) => a.name === 'refute')!
    expect(flat(refute.delegation)).toContain('With no candidate it is not started')
  })

  it('has the env run report list only env’s own steps, in its own section', () => {
    const env = read(skillDir, 'review', 'run-reports', 'env.md')
    const own = env.split("## This agent's steps")[1]!.split('## Where it goes')[0]!
    const steps = own.split('\n').filter((l) => /^\d+\. /.test(l))
    expect(steps).toHaveLength(8)
    expect(steps[0]).toMatch(/runbook/)
    expect(steps.at(-1)).toMatch(/00-env\.md/)
    // No other phase is named in env's own steps, nor anywhere else in the env template (the common part names the agents' list, not steps).
    expect(own).not.toMatch(/\b(spec|verify|hunt|refute|merge|intent|builder)\b/i)
  })
})

describe('the review stop rule is written once, in the review step', () => {
  const stopRuleTexts = {
    'review.md': flat(read(skillDir, 'workflow', 'review.md')),
    'review.light.md': flat(read(skillDir, 'workflow', 'review.light.md')),
    'review.thorough.md': flat(read(skillDir, 'workflow', 'review.thorough.md')),
    'review.maximum.md': flat(read(skillDir, 'workflow', 'review.maximum.md')),
    'todo-review-ticket.md': flat(review('agents/todo-review-ticket.md')),
  }

  it('review.md gives the most rounds, the two ends, the last fix pass, the one check of the fixes and the open list', () => {
    for (const phrase of [
      'The number of rounds this workflow gives is the most the ticket gets, not a quota.',
      "Only the ticket's own words, or a person who raises the number on the Workflow page, give more.",
      '**the last of those rounds**, whatever it found',
      '**a round whose reproduced findings are all minor** (at least one reproduced finding: a round with only traced findings is not one)',
      'comes one last fix pass, and no further review round',
      '**The fix check**: one agent checks only those fixes.',
      "carry this round's number, so the board counts no new round",
      '**Open after review**',
      'half or more of their reproduced findings from the previous fix pass',
    ])
      expect(stopRuleTexts['review.md'], phrase).toContain(phrase)
  })

  it('a ticket with one round is pointed at no rule of a later round, and a re-run after the last fix check starts no round', async () => {
    const res = await asAgent(`/api/projects/${projectId}/workflow/effective?preset=thorough&complexity=max`)
    expect(((await res.json()) as { text: string }).text).toContain('Rounds\n  after the first')
    const { applyFlow } = await import('./workflow')
    const { resolveWorkflow } = await import('#/lib/workflow')
    const one = resolveWorkflow('thorough', { rounds: { mid: 1 } }, 'mid').flow
    for (const file of ['review.md', 'review.light.md', 'review.thorough.md', 'review.maximum.md'])
      expect(flat(applyFlow(read(skillDir, 'workflow', file), one)), file).not.toContain(
        'Rounds after the first',
      )
    expect(stopRuleTexts['review.md']).toContain(
      'starts no further round, unless a person sent the ticket back since',
    )
    expect(stopRuleTexts['review.md']).toContain('from the previous fix pass and another round is left')
  })

  it('the review skill and the refute agent give a next round only while the workflow has one left', () => {
    for (const file of ['agents/feature-review-refute.md', 'skills/feature-review/SKILL.md'])
      expect(flat(review(file)), file).toContain('while the workflow has a round left')
  })

  it.each(Object.keys(stopRuleTexts).filter((n) => n !== 'review.md'))(
    '%s does not state it again',
    (name) => {
      const text = stopRuleTexts[name as keyof typeof stopRuleTexts]
      expect(text).not.toContain('all minor')
      expect(text).not.toContain('last fix pass for')
    },
  )

  it('every served paragraph that states the minor-only end also says a reproduced finding is needed, in the same paragraph', async () => {
    // Every phrasing a served text uses for the minor-only end; matched case-insensitively, so the guard only widens.
    const minorOnlyPhrasings = [
      'are all minor',
      'all minor',
      'all small',
      'minor-only',
      'minor only',
      'only small findings',
    ]
    const { DEFAULT_AGENTS, FILES_AGENTS } = await import('./defaultAgents')
    const texts: Record<string, string> = { ...(await servedTexts()) }
    texts['board.md'] = read(skillDir, 'board.md')
    for (const dir of ['workflow', 'review/agents', 'review/run-reports']) {
      for (const file of fs.readdirSync(path.join(skillDir, dir)))
        if (file.endsWith('.md')) texts[`${dir}/${file}`] = read(skillDir, dir, file)
    }
    for (const skill of fs.readdirSync(path.join(skillDir, 'review', 'skills')))
      texts[`review/skills/${skill}/SKILL.md`] = read(skillDir, 'review', 'skills', skill, 'SKILL.md')
    for (const agent of [...DEFAULT_AGENTS, ...FILES_AGENTS])
      texts[`default agent ${agent.name}`] = `${agent.instructions}\n\n${agent.delegation}`
    for (const preset of WORKFLOW_PRESETS)
      for (const complexity of COMPLEXITIES)
        texts[`workflow ${preset} ${complexity}`] = await workflowText(preset, complexity)
    texts['workflow.ts'] = read(skillDir, '..', '..', 'lib', 'workflow.ts')
    texts['reviewStop.ts'] = read(skillDir, '..', 'reviewStop.ts')

    const missing: string[] = []
    for (const [name, text] of Object.entries(texts))
      for (const paragraph of text.split(/\n\s*\n/))
        if (
          minorOnlyPhrasings.some((phrase) => flat(paragraph).toLowerCase().includes(phrase)) &&
          !flat(paragraph).includes('at least one reproduced finding')
        )
          missing.push(`${name}: ${flat(paragraph).slice(0, 120)}…`)
    expect(missing).toEqual([])
  })

  it.each(Object.entries(stopRuleTexts))(
    '%s never asks the human about a round and never says keep going',
    (name, text) => {
      expect(text, name).not.toContain('keep going')
      expect(text, name).not.toContain('whatever the count')
      expect(text, name).not.toContain('until a round is clean')
      for (const sentence of text.split(/(?<=[.;:])\s/)) {
        if (/\bround/.test(sentence) && sentence.includes('?')) expect(sentence, name).toBe('')
      }
    },
  )
})

describe('the spec returns its questions sorted, asks one card at spec time, and keeps one spec through the rounds', () => {
  const workflowFile = (name: string) => flat(read(skillDir, 'workflow', name))

  it('the served spec texts sort the questions: at most three decisive ones with two readings, the details taken as defaults', async () => {
    for (const text of [
      workflowFile('spec.md'),
      workflowFile('spec2.md'),
      flat(await workflowText('standard', 'mid')),
    ]) {
      expect(text).toContain('decisive')
      expect(text).toContain('at most three')
      expect(text).toContain('details')
      expect(text).toContain('default')
      expect(text).toContain('Readings I chose')
    }
    expect(workflowFile('spec.md')).toContain('two readings with visibly different results')
    expect(workflowFile('spec2.md')).toContain('two readings with visibly different results')
    expect(workflowFile('build.md')).toContain('at most three')
  })

  it('the spec card has two options in every text that gives them: one recommended, the reply names the readings', async () => {
    const texts = [
      workflowFile('spec.md'),
      workflowFile('spec2.md'),
      workflowFile('build.md'),
      flat(review('agents/todo-review-ticket.md')),
      flat(await workflowText('standard', 'mid')),
      flat(read(skillDir, '..', 'defaultAgents.ts')),
      flat(read(skillDir, '..', '..', 'lib', 'workflow.ts')),
    ]
    for (const text of texts) {
      expect(text).toContain('Take every recommended reading')
      expect(text).toContain('Answer each question in the reply')
      expect(text).not.toContain('the recommended readings first')
      expect(text).not.toContain('the recommended readings as the first options')
    }
    expect(workflowFile('spec.md')).toContain('It has exactly two options')
  })

  it('the spec agent returns its questions in two groups: decisive ones (at most three, with two readings) and details taken as defaults', () => {
    const agent = flat(review('agents/feature-review-spec.md'))
    expect(agent).toContain('decisive')
    expect(agent).toContain('details')
    expect(agent).toContain('at most three')
    expect(agent).toContain('default')
    expect(agent).toContain('Readings I chose')
  })

  it('the ticket agent posts one card at spec time, and a ticket with no decisive question gets no card', async () => {
    const ticket = flat(review('agents/todo-review-ticket.md'))
    expect(ticket).toContain('as one card at spec time')
    expect(ticket).toContain('A ticket with no decisive question gets no card')
    expect(flat(await workflowText('standard', 'mid'))).toContain('on one decision card')
  })

  it('the summary text puts the state line first, then Readings I chose as the first section, before Rules I bent and Extras I added', () => {
    const summary = workflowFile('summary.md')
    expect(summary.startsWith("The ticket's summary")).toBe(true)
    const at = summary.indexOf('**Readings I chose** is its first section, right after that line')
    expect(at).toBeGreaterThan(-1)
    expect(summary).toContain('Its first line is its state line')
    expect(summary).toContain('what is **Open after review** (`none` when nothing is)')
    expect(at).toBeLessThan(summary.indexOf('Then, short and to the point'))
    expect(at).toBeLessThan(summary.indexOf('**Rules I bent**'))
    expect(summary).not.toContain('listed last')
  })

  it('the spec step, the spec agent, the ticket agent and the verify text name the append-only spec and "replaced by"', () => {
    for (const text of [
      workflowFile('spec.md'),
      flat(review('agents/feature-review-spec.md')),
      flat(review('agents/todo-review-ticket.md')),
    ]) {
      expect(text).toContain('append-only')
      expect(text).toContain('replaced by C<n>')
    }
    const verify = flat(review('agents/feature-review-verify.md'))
    expect(verify).toContain('replaced by C<n>')
    expect(flat(review('skills/feature-review/SKILL.md'))).toContain('the spec is append-only')
    expect(flat(review('skills/feature-review/SKILL.md'))).toContain('replaced by C<n>')
    expect(verify).toContain('is not judged')
    expect(verify).toContain('never a `FAIL`')
  })

  it("the spec run report asks for the sorted questions and for criteria from the code and the human's words", () => {
    const report = flat(review('run-reports/spec.md'))
    expect(report).toContain('sorted')
    expect(report).toContain('the decisive ones first')
    expect(report).toContain("from the code and the human's words")
    expect(report).toContain("from a test's title")
    expect(flat(review('agents/feature-review-spec.md'))).toContain("never from a test's title")
    expect(workflowFile('spec.md')).toContain("never a test's title")
  })

  it('the spec agent names the decision source, the one a criterion takes when the human answers a card', () => {
    expect(flat(review('agents/feature-review-spec.md'))).toContain(
      "`decision` (the human's answer on a decision card, in the human's words)",
    )
  })

  it('no served spec text demotes a decisive question into a default: every decisive question goes on the one card', async () => {
    const texts = [
      workflowFile('spec.md'),
      workflowFile('spec2.md'),
      flat(review('agents/feature-review-spec.md')),
      flat(review('agents/todo-review-ticket.md')),
      flat(review('run-reports/spec.md')),
      flat(await workflowText('standard', 'mid')),
    ]
    for (const text of texts) expect(text).not.toMatch(/demot/)
    for (const text of [
      workflowFile('spec.md'),
      workflowFile('spec2.md'),
      flat(review('agents/feature-review-spec.md')),
      flat(review('agents/todo-review-ticket.md')),
    ]) {
      expect(text).toContain('every decisive question goes on the one card')
    }
  })

  it('spec.md and spec2.md say a two-readings point is always asked at the spec step, so a card after the build is only for a product choice the spec could not have known', () => {
    const sentence =
      'A two-readings point is always asked here, at the spec step: a card after the build is only for a product choice the spec could not have known.'
    expect(workflowFile('spec.md')).toContain(sentence)
    expect(workflowFile('spec2.md')).toContain(sentence)
  })
})

describe('review evidence: reproduced or traced, browser kit, real-CLI sandbox, off-host criteria and notes', () => {
  const bundle = (file: string) => flat(review(file))
  const skill = () => bundle('skills/feature-review/SKILL.md')

  it('has the refute agent issue reproduced, traced, refuted or depends on intent, with a run required for major and medium refutations', () => {
    const refute = bundle('agents/feature-review-refute.md')
    expect(refute).toContain('- Verdict: REPRODUCED | TRACED | REFUTED | DEPENDS ON INTENT')
    expect(refute).toContain(
      'The Verdict column holds `reproduced`, `traced`, `refuted` or `depends on intent`.',
    )
    expect(refute).toContain('`REPRODUCED`: a run reproduced it.')
    expect(refute).toContain(
      '`TRACED`: no run reproduced it, but the failing path is fully traced with line references and no refutation applies.',
    )
    expect(refute).toContain(
      'For a `major` or `medium` candidate the refutation must be backed by a run that attempts the scenario and shows it does not happen, or a run-backed impossible-input proof; a code-only refutation is not enough: record `TRACED` and say why no run was possible.',
    )
    expect(refute).toContain('a round whose reproduced findings are all `minor` is followed by a delta round')
    expect(refute).toContain(
      '- Evidence: <repro command and outcome for REPRODUCED or refuted-by-run, paths for TRACED>',
    )
    expect(refute).not.toMatch(/\bCONFIRMED\b|\bPLAUSIBLE\b/)
    const report = bundle('run-reports/refute.md')
    expect(report).toContain(
      '`candidates`, `reproduced`, `traced`, `refuted`, and `major`, `medium`, `minor`',
    )
    expect(report).not.toMatch(/`confirmed`|`plausible`/)
  })

  it('has the verify agent label every criterion result pass or fail as reproduced or traced, or unverified, or off-host', () => {
    const verify = bundle('agents/feature-review-verify.md')
    expect(verify).toContain(
      'Every criterion result says how it was obtained, never a bare `PASS` or `FAIL`.',
    )
    expect(verify).toContain('`PASS (reproduced)` / `FAIL (reproduced)` when you obtained it by execution')
    expect(verify).toContain('`PASS (traced)` / `FAIL (traced)` when only a static read could establish it')
    expect(verify).toContain('`OFF-HOST (<who>)` for a criterion the spec marked off-host')
    expect(verify).toContain('`PASS (reproduced)` requires execution of the real code, not a mock.')
    expect(verify).toContain(
      'record `OFF-HOST (<who>)` with the same who the spec names, keep it out of **Unverified**',
    )
    expect(verify).toContain('## Off-host criteria (checked elsewhere)')
    const report = bundle('run-reports/verify.md')
    expect(report).toContain(
      '`criteria`, `passed`, `failed`, `unverified`, `reproduced`, `traced`, `offHost`, `browserProbesDone` and `browserProbesNotDone`',
    )
    expect(report).toContain(
      '`PASS (reproduced)`, `PASS (traced)`, `FAIL (reproduced)`, `FAIL (traced)`, `UNVERIFIED` or `OFF-HOST (<who>)`',
    )
  })

  it('has the hunt record each candidate by evidence, reproduced or traced', () => {
    const hunt = bundle('agents/feature-review-hunt.md')
    expect(hunt).toContain('- Evidence: <repro command and output excerpt, or traced path with line refs>')
    expect(hunt).toContain('- Evidence type: reproduced | traced')
    expect(hunt).not.toContain('- Reproduced: yes | no')
    expect(hunt).toContain('probe, test, HTTP or browser run = `reproduced`; a static read = `traced`')
    const report = bundle('run-reports/hunt.md')
    expect(report).toContain('`candidates` produced, `dropped`, and `kept`, `patchesWritten`')
    expect(report).toContain(
      '`reproduced` and `traced` (candidates by evidence type), and `browserProbesDone` and `browserProbesNotDone`',
    )
  })

  it('has the report and summary verdict lines carry the reproduced and traced counts, and the verdict rule needs a run for major and medium findings', () => {
    const text = skill()
    expect(text).toContain('**Verdict:** <VERDICT> — <N> reproduced, <M> traced')
    expect(text).toContain('**Verdict:** <verdict> — <N> reproduced, <M> traced')
    expect(text).toContain(
      'where N is the findings whose verdict is `reproduced` plus the criteria recorded `PASS (reproduced)` or `FAIL (reproduced)`',
    )
    expect(text).toContain('`COULD NOT VERIFY` if any `major` or `medium` finding is only `traced`')
    expect(text).toContain('half the criteria that are not `OFF-HOST` are `UNVERIFIED`')
    expect(text).not.toContain('half the criteria are not `PASS (reproduced)` or `UNVERIFIED`')
    expect(text).toContain(
      '`DO NOT SHIP` if any `reproduced` `major`. `SHIP AFTER FIXES` if any `reproduced` `medium` or `minor`. Otherwise `SHIP` (a `traced` `minor` is reported and does not stop the ship).',
    )
    expect(text).toContain(
      '`COULD NOT VERIFY` for any `major` or `medium` finding that is only `traced` (not reproduced)',
    )
    const report = bundle('skills/feature-review/report-template.md')
    expect(report).toContain(
      '**Verdict:** SHIP | SHIP AFTER FIXES | DO NOT SHIP | COULD NOT VERIFY — <N> reproduced, <M> traced',
    )
    expect(report).toContain('## Reproduced findings')
    expect(report).toContain('## Traced findings (traced, not reproduced)')
    expect(report).toContain('## Off-host criteria (checked elsewhere)')
    const summary = bundle('skills/feature-review/summary-template.md')
    expect(summary).toContain('**Verdict:** <verdict> — <N> reproduced, <M> traced')
    expect(summary).toContain('verdict `<reproduced|traced>`')
    expect(summary).toContain(
      'every acceptance criterion is `PASS (reproduced)` by execution, not `PASS (traced)`',
    )
  })

  it('has the env phase provision a browser kit and a real-CLI sandbox, recorded in 00-env.md', () => {
    const env = bundle('agents/feature-review-env.md')
    expect(env).toContain('## Browser kit')
    expect(env).toContain('`WORKDIR/browser-kit.mjs`')
    expect(env).toContain('desktop width (1280×800) and phone width (390×844)')
    expect(env).toContain('`WORKDIR/shots/<name>-desktop.png`')
    expect(env).toContain('## Real-CLI sandbox')
    expect(env).toContain('`WORKDIR/homes/<cli>`')
    expect(env).toContain('never a stand-in or a mock')
    expect(env).toContain("Never read, edit or touch the developer's real config")
    expect(env).toContain('pass `HOME=<throwaway>`')
    const template = env.slice(env.indexOf('## Output: `00-env.md`'))
    expect(template).toContain('## Browser kit')
    expect(template).toContain('- Script: `<WORKDIR>/browser-kit.mjs`')
    expect(template).toContain('- Screenshots folder: `<WORKDIR>/shots/`')
    expect(template).toContain('## Real-CLI sandbox')
    expect(template).toContain('- Home: `<WORKDIR>/homes/<cli>`')
    expect(template).toContain(
      'an unavailable real CLI is listed under Unavailable, never replaced by a stand-in',
    )
    const report = bundle('run-reports/env.md')
    expect(report).toContain('`services`, `failures`, `browserKits`')
    expect(report).toContain('`cliSandboxes`')
  })

  it('has hunts and verify use the browser kit, and makes "browser probes: not done" a gate return', async () => {
    const hunt = bundle('agents/feature-review-hunt.md')
    expect(hunt).toContain('use the **browser kit** the env phase named in `00-env.md`')
    expect(hunt).toContain('never a Playwright script of your own or browser tools you happen to have')
    expect(hunt).toContain('`browser probes: not done` on a UI change is a gate return')
    const verify = bundle('agents/feature-review-verify.md')
    expect(verify).toContain("Use the env phase's **browser kit** in `00-env.md`")
    expect(verify).toContain('`browser probes: not done` is a gate return')
    const text = skill()
    expect(text).toContain('**Browser probes are a gate on a UI change.**')
    expect(text).toContain(
      'a report that says `browser probes: not done` is a gate return that consumes no review round',
    )
    expect(text).toContain('the **browser kit** (`WORKDIR/browser-kit.mjs`')
    expect(text).toContain('the **real-CLI sandbox** (`WORKDIR/homes/<cli>`')
    expect(text).toContain(
      'plus a **Browser kit** line naming the kit the reviewer writes and the URL of the page it starts when the diff changes what a browser renders and the browser flag is `yes`',
    )
    const ticketAgent = bundle('agents/todo-review-ticket.md')
    expect(ticketAgent).toContain(
      'a report that says `browser probes: not done` is a gate return that consumes no review round.',
    )
    const gate = flat(await workflowText('standard', 'mid'))
    expect(gate).toContain(
      'a report that says `browser probes: not done` goes back without consuming a review round',
    )
    expect(gate).toContain('Browser probes are a gate on a UI change.')
    const light = flat(await workflowText('light', 'mid'))
    expect(light).toContain(
      'a report that says `browser probes: not done` is a gate return that consumes no review round',
    )
  })

  it('has the spec decide an off-host criterion once, with who checks it, and verify report it as OFF-HOST', async () => {
    const spec = bundle('agents/feature-review-spec.md')
    expect(spec).toContain('| # | Criterion | Source | Method | Off-host | Pass looks like |')
    expect(spec).toContain('marked `off-host` when this review host cannot check it at all')
    expect(spec).toContain(
      'Name **who checks it** (`CI`, `human on Windows`, `human on a device`, …) in the Off-host column',
    )
    expect(spec).toContain(
      'later phases record `OFF-HOST (<who>)` and never ask again or carry it as unverified',
    )
    const report = bundle('run-reports/spec.md')
    expect(report).toContain('`criteria`, `questions` and `offHost`')
    const skillText = skill()
    expect(skillText).toContain('An `OFF-HOST` criterion is excluded from the list and is not unverified')
    expect(flat(await workflowText('standard', 'mid'))).toContain(
      'every acceptance criterion is PASS by execution or OFF-HOST',
    )
    expect(flat(await workflowText('light', 'mid'))).toContain(
      'each shows execution of the real code, is `OFF-HOST` with who checks it, or is `UNVERIFIED` only for a reason in **Escalation**',
    )
    expect(skillText).toContain(
      '*Off-host criteria (checked elsewhere)* lists every criterion the spec marked `off-host`',
    )
  })

  it('passes NOTES to every phase agent and says the notes carry the repo vitest output line', () => {
    const text = skill()
    expect(text).toContain('Pass its path to **every** phase agent that the plan lists')
    expect(text).toContain('each phase reads the notes before it runs commands')
    expect(text).toContain(
      "the repo's vitest output line (the documented flag or setting that makes console output visible)",
    )
    expect(text).toContain(
      "the `NOTES` path written above (every phase reads the notes before it runs commands; they carry the repo's vitest output line)",
    )
    expect(bundle('agents/feature-review-env.md')).toContain(
      "the repo's vitest output line that makes console output visible",
    )
  })
})
