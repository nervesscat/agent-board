import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { beforeAll, describe, expect, it } from 'vitest'

import type { Complexity } from '#/lib/constants'
import type { PresetTweak, WorkflowPresetId } from '#/lib/workflow'

// The db module opens SQLite at import; point it at a throwaway directory before anything loads it.
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-intent-check-'))

const skillDir = path.join(import.meta.dirname, 'skill')
const read = (...parts: string[]) => fs.readFileSync(path.join(...parts), 'utf8').replace(/\r\n/g, '\n')
const flat = (text: string) => text.replace(/\s+/g, ' ')
const workflowFile = (name: string) => read(skillDir, 'workflow', name)
const agentFile = () => read(skillDir, 'review', 'agents', 'feature-review-intent.md')
const intentTemplate = () => read(skillDir, 'review', 'run-reports', 'intent.md')

let renderText: typeof import('./workflow').renderWorkflowText
let resolve: typeof import('#/lib/workflow').resolveWorkflow
let levelSource: typeof import('#/lib/workflowKinds').levelSource
let customSource: typeof import('#/lib/workflow').customSource
beforeAll(async () => {
  renderText = (await import('./workflow')).renderWorkflowText
  resolve = (await import('#/lib/workflow')).resolveWorkflow
  levelSource = (await import('#/lib/workflowKinds')).levelSource
  customSource = (await import('#/lib/workflow')).customSource
})
const render = (preset: WorkflowPresetId, complexity: Complexity, tweak?: PresetTweak) =>
  renderText(resolve(preset, tweak, complexity), {
    source: 'project',
    projectPreset: preset,
    ticketId: null,
  })

/**
 * The three kinds of likely push-back, each with anonymized cases of the readings and defects that were only
 * caught on the human's side. The intent check must name each category and foreground these over per-ask
 * verdicts; a narrow reading and a visible defect are what a first look would catch, so they come first.
 */
const PUSHBACK_CASES = [
  {
    kind: 'narrow reading',
    words: ['example', 'scope'],
    cases: [
      'a request for complete new styles built as recolors of a template',
      'the automatic mode is just for Claude',
      'consistent across all filters',
    ],
  },
  {
    kind: 'wrong at first sight',
    words: ['first ten seconds', 'visible'],
    cases: [
      'two scrollbars overlapping',
      'a tooltip that never comes back after a scroll',
      'a text input where a picker is expected',
    ],
  },
  {
    kind: 'manual step in an automatic flow',
    words: ['automatic'],
    cases: ['a flow the human asked to be automatic still asks the human to do a step by hand'],
  },
] as const

describe('the intent check names what the human would push back on', () => {
  it('explains each push-back kind, with the scope read narrowly and the defect seen at first sight', () => {
    const text = flat(agentFile())
    for (const { kind, words } of PUSHBACK_CASES) {
      expect(text, kind).toContain(kind)
      for (const word of words) expect(text.toLowerCase(), `${kind}: ${word}`).toContain(word)
    }
    // The categories are the three the process study found, and the check lists up to three.
    expect(text).toContain('up to three things this human may object to')
    // Examples of each: an example treated as the scope, a defect visible at once, a manual step.
    for (const { cases } of PUSHBACK_CASES)
      for (const example of cases) expect(text, example).toContain(example)
    // Every push-back carries its evidence: a screenshot on a UI result run, a file:line or excerpt on a
    // non-UI result run, and a spec line on a plan run; never an item without any evidence.
    expect(text).toContain('every item carries a screenshot path')
    expect(text).toContain("a gap to report in your run report's `gaps` and `unverified`")
    expect(text).not.toContain('or none when no screenshot')
    expect(text).toContain('On a **non-UI result run**')
    expect(text).toContain(
      'otherwise the file path with the line or exact excerpt where the objection is seen',
    )
    expect(text).toContain('never an item with neither')
    expect(text).toContain('a file:line or excerpt on a non-UI result run')
    expect(text).toContain('cites the spec line')
    // The files/content procedures, summary, run-report template and the workflow carry the same evidence rule.
    expect(flat(workflowFile('intent.files.md'))).toContain(
      'a screenshot when the work renders visually, otherwise the file path with the line or exact excerpt where the objection is seen',
    )
    expect(flat(workflowFile('intent.content.md'))).toContain(
      'a screenshot when the draft renders visually, otherwise the file path with the line or exact excerpt where the objection is seen',
    )
    expect(flat(workflowFile('summary.files.md'))).toContain(
      'a screenshot when the work renders visually, otherwise the file path with the line or exact excerpt',
    )
    expect(flat(workflowFile('summary.md'))).toContain(
      'a screenshot on a UI result run, or the file path with its line or exact excerpt on a non-UI result run',
    )
    expect(flat(intentTemplate())).toContain('a file:line or exact excerpt on a non-UI result run')
    // And it is not a failure by itself: a check can match with push-backs.
    expect(text).toContain('a check can be `matches` with push-backs')
    // The report template carries the same three kinds, and the summary takes them into Check these first.
    const template = flat(intentTemplate())
    for (const { kind } of PUSHBACK_CASES) expect(template, `template: ${kind}`).toContain(kind)
    const summary = flat(workflowFile('summary.md'))
    for (const kind of ['narrow reading', 'wrong at first sight', 'manual step in an automatic flow'])
      expect(summary, `summary: ${kind}`).toContain(kind)
  })

  it('puts the push-backs right after Readings I chose, before what the change does', () => {
    const summary = flat(workflowFile('summary.md'))
    expect(summary).toContain(
      '**Check these first**, right after **Readings I chose**, before what the change does',
    )
    expect(summary.indexOf('Check these first')).toBeLessThan(
      summary.indexOf('what the change does and its current state'),
    )
    expect(summary).toContain('up to three, one line each with its kind')
    expect(summary).toContain('`none` when the check listed none')
    // The files kind's summary carries it too, so the rule is not software-only.
    expect(flat(workflowFile('summary.files.md'))).toContain('Check these first')
  })
})

describe('the intent check drives the running result on a UI ticket', () => {
  it('requires all four views and the feature used once, and never matches without them', () => {
    const text = flat(agentFile())
    expect(text).toContain('desktop width and phone width')
    expect(text).toContain('1440×900 and 390×844')
    expect(text).toContain('light mode and dark mode')
    expect(text).toContain('Use the feature once')
    expect(text).toContain(
      'desktop light`, `desktop dark`, `phone light`, `phone dark`, and `the feature used once',
    )
    expect(text).toContain('A verdict without that drive is `not checked`, never `matches`')
    expect(text).toContain(
      'the ready Playwright browser script the brief hands you (`WORKDIR/intent-drive.mjs`)',
    )
    // The report format has the drive before the verdict, so a missing view is visible before the call.
    const out = agentFile().split('## Output')[1]!.split('```')[1]!
    expect(out.indexOf('## Drove')).toBeGreaterThan(out.indexOf('## Asks'))
    expect(out.indexOf('## Verdict')).toBeGreaterThan(out.indexOf('## Drove'))
    expect(out).toContain('not done (<why>)')
  })

  it('has the served workflow say the same for a UI ticket, and leave a non-UI ticket without a browser', () => {
    for (const preset of ['light', 'standard', 'thorough', 'maximum'] as const) {
      const text = flat(render(preset, 'mid'))
      expect(text, preset).toContain(
        'drive the running result at desktop width and phone width, light and dark, and use the feature once',
      )
      expect(text, preset).toContain('a verdict without that drive is `not checked`, never `matches`')
      expect(text, preset).toContain('Non-UI tickets (docs, scripts, pure')
    }
  })

  it('hands the check the preview URL and a ready browser script from the preview step', () => {
    const preview = flat(workflowFile('preview.md'))
    expect(preview).toContain('reuse the ready browser script the gate')
    expect(preview).toContain('or prepare it when none did')
    expect(preview).toContain('`WORKDIR/intent-drive.mjs`')
    expect(preview).toContain('opens the preview URL')
    expect(preview).toContain('uses the feature once')
    expect(preview).toContain('Hand the check the preview URL, the script path and the screenshots')
    // With the intent check turned off the preview step asks for no script.
    const none = flat(render('standard', 'low', { steps: { intent: { enabled: false } } }))
    expect(none).not.toContain('intent-drive.mjs')
  })

  it('when the preview step is off, the ticket agent starts the app and writes the script for the UI check', () => {
    const variants: [string, WorkflowPresetId, Complexity, PresetTweak | undefined][] = [
      ['Light mid preview off', 'light', 'mid', { steps: { preview: { enabled: false } } }],
      ['Standard mid preview off', 'standard', 'mid', { steps: { preview: { enabled: false } } }],
      ['Standard low preview off', 'standard', 'low', { steps: { preview: { enabled: false } } }],
    ]
    for (const [name, preset, complexity, tweak] of variants) {
      const text = flat(render(preset, complexity, tweak))
      expect(text, name).toContain(
        'the ticket agent starts the running app from the worktree on a free port from `PORTS` with a copy of the data (never the live data)',
      )
      expect(text, name).toContain('writes the ready browser script `WORKDIR/intent-drive.mjs`')
      expect(text, name).toContain('hands the check that URL, the script and the screenshots')
      expect(text, name).toContain('keeping the app running for the check and stopping it by PID afterwards')
      expect(text, name).toContain('`not checked`, never `matches`')
      // Nothing relies on an env/setup phase that is absent in Light or after review teardown.
      expect(text, name).not.toContain('the setup left')
      expect(text, name).not.toContain('when the env phase leaves')
      expect(text, name).not.toContain('the env phase leaves')
    }
    // A preview-off intent step does not claim a preview link from a preview step that is not run.
    const lightOff = flat(render('light', 'mid', { steps: { preview: { enabled: false } } }))
    expect(lightOff).not.toContain('preview link (from the preview step)')
    expect(lightOff).toContain('this workflow runs no preview step')
  })

  it('runs a mixed-kind default with intent before preview by handing the check a ticket-agent app and script', () => {
    const w = resolve(levelSource(['writing', 'software'], 'writing', 'standard'), undefined, 'mid')
    expect(w.order.indexOf('intent')).toBeLessThan(w.order.indexOf('preview'))
    expect(w.flow.intentFirst).toBe(true)
    const text = flat(renderText(w, { source: 'project', projectPreset: 'standard', ticketId: null }))
    expect(text).toContain(
      'The intent check ran before this preview was made, so it is not given this preview.',
    )
    expect(text).toContain(
      'On a UI ticket the ticket agent first starts the review app from the worktree on a free port from `PORTS` with a copy of the data (never the live data), writes the ready browser script `WORKDIR/intent-drive.mjs` (opens that URL, drives desktop and phone width, light and dark, uses the feature once, saves screenshots under `WORKDIR/intent-shots/`), and hands the check that URL, the script and its screenshots',
    )
    expect(text).toContain(
      'the check drives it at desktop and phone width, light and dark, and uses the feature once, and without that drive the verdict is `not checked`, never `matches`, fixed and re-run (not a builder return)',
    )
    expect(text).toContain('This preview step then starts the real preview later as usual.')
    // The intent step and its procedure say the ticket agent provides the app and script for UI tickets.
    expect(text).toContain('else it starts the app from the working copy on a free port from `PORTS`')
    expect(text).toContain('and writes the script')
    expect(text).toContain(
      'For a ticket that touches a browser UI (a mixed default with a software secondary)',
    )
    expect(text).toContain(
      'else an app the ticket agent started from the worktree on a free port from `PORTS` with a copy of the data (never the live data), kept running for the check and stopped by its PID afterwards',
    )
    expect(text).toContain('fix the handoff and run it again')
  })

  it('drives the preview on an early-look UI run alongside round 1 too', () => {
    const agent = flat(agentFile())
    expect(agent).toContain(
      "A run alongside review round 1 (for a ticket that touches UI or starts from the human's own words) gets the human's words, the diff at the head the first gate passed, the running result (the preview the gate started for the early look when the preview step runs, or the app the ticket agent started from the worktree on a free port from `PORTS` with a copy of the data when no preview runs before the check), the ready browser script (`WORKDIR/intent-drive.mjs`) and the screenshots taken then",
    )
    expect(agent).toContain('without that drive its verdict is `not checked`, never `matches`')
    for (const preset of ['light', 'standard'] as const) {
      const text = flat(render(preset, 'mid'))
      expect(text, preset).toContain(
        "For an early-look ticket (the claim step's item 5) it also runs once alongside review round 1: start it as round 1 starts, on the head the first gate passed, briefed with the human's own words (below) and the diff at that head, the preview the gate started for the early look (its URL), the ready browser script (`WORKDIR/intent-drive.mjs`) and the screenshots the gate took.",
      )
      expect(text, preset).toContain(
        'On a UI early-look ticket the check drives that preview at desktop and phone width, light and dark, and uses the feature once like any result run; without that drive the verdict is `not checked`, never `matches`, and you fix the handoff and rerun this run (not a builder return).',
      )
      expect(text, preset).toContain(
        'On a UI ticket also prepare the ready browser script the intent check drives, as the preview step describes (`WORKDIR/intent-drive.mjs`: desktop and phone width, light and dark, the feature once, `WORKDIR/intent-shots/`), and hand it with the preview URL and the screenshots to the intent check (that step says how).',
      )
    }
  })
})

describe('the intent check runs on the plan after the spec', () => {
  it('reads the spec’s readings and loops back to the spec before anything is built', () => {
    const text = flat(workflowFile('intent.md'))
    expect(text).toContain('On the plan, once after the spec is complete and before anything is built')
    expect(text).toContain('both specs are written and reconciled into `WORKDIR/01-spec.md`')
    expect(text).toContain("the second spec step has written this ticket's only spec to `WORKDIR/01-spec.md`")
    expect(text).toContain(
      '`WORKDIR/01-spec.md`: its intent, acceptance criteria, Readings I chose and two-readings points',
    )
    expect(text).toContain('returns `matches` or `does not match`, never `not checked`')
    expect(text).toContain('the plan check again')
    expect(text).toContain('The plan check never asks the human and never posts a card')
    // The spec step points at it, and a workflow with no spec step does not.
    expect(flat(workflowFile('spec.md'))).toContain('The plan check comes next, before anything is built')
    expect(flat(workflowFile('spec2.md'))).toContain('The plan check comes next, before anything is built')
    expect(flat(render('light', 'mid'))).not.toContain('On the plan, once after the spec')
    const standard = flat(render('standard', 'mid'))
    expect(standard).toContain('On the plan, once after the spec is complete')
    expect(standard).toContain('When the spec step has returned its `WORKDIR/01-spec.md`')
    expect(standard).toContain('goes back to the spec step')
  })

  it('places the plan check once after the plan is complete: after spec in Standard, after reconciliation in Maximum', () => {
    for (const preset of ['standard', 'thorough'] as const) {
      const text = render(preset, 'mid')
      const build = text.search(/^## \d+\. Build/m)
      const spec = text.search(/^## \d+\. Spec/m)
      const plan = text.indexOf('The plan check comes next')
      expect(plan, preset).toBeGreaterThan(spec)
      expect(plan, preset).toBeLessThan(build)
      expect(text, preset).not.toContain('reconciled into `WORKDIR/01-spec.md`')
    }
    // Maximum with both specs: the plan check is after the reconciliation, never between spec and spec2.
    const max = render('maximum', 'mid')
    const spec2At = max.search(/^## \d+\. Second spec/m)
    const buildAt = max.search(/^## \d+\. Build/m)
    const specAt = max.search(/^## \d+\. Spec/m)
    expect(specAt).toBeGreaterThan(-1)
    expect(spec2At).toBeGreaterThan(specAt)
    expect(max.slice(specAt, spec2At)).not.toContain('plan check')
    const spec2Section = max.slice(spec2At, buildAt)
    expect(spec2Section).toContain('Reconcile them yourself')
    const planAt = spec2Section.indexOf('The plan check comes next')
    expect(planAt).toBeGreaterThan(spec2Section.indexOf('Reconcile them yourself'))
    expect(spec2Section).toContain('Once the two specs are reconciled')
    expect(flat(max)).toContain(
      'Once the two specs are reconciled and `WORKDIR/01-spec.md` is rewritten as the reconciled spec, the intent check runs once on the plan',
    )
    expect(flat(max)).toContain('goes back to the reconciliation of this step')
    // Maximum with the second spec off: one spec, so the plan check follows it, with nothing to reconcile.
    const oneSpec = render('maximum', 'mid', { steps: { spec2: { enabled: false } } })
    const oneSpecSpec = oneSpec.slice(oneSpec.search(/^## \d+\. Spec/m), oneSpec.search(/^## \d+\. Build/m))
    expect(oneSpecSpec).toContain('The plan check comes next, before anything is built')
    expect(oneSpecSpec).not.toContain('reconciled into')
    // Maximum with the first spec off: the second spec is the only one, and the plan check follows it.
    const onlySpec2 = render('maximum', 'mid', { steps: { spec: { enabled: false } } })
    const only2At = onlySpec2.search(/^## \d+\. Second spec/m)
    const onlyBuild = onlySpec2.search(/^## \d+\. Build/m)
    const only2 = onlySpec2.slice(only2At, onlyBuild)
    expect(only2).toContain('The spec step is skipped for this ticket')
    expect(flat(only2)).toContain(
      'Once this spec is written to `WORKDIR/01-spec.md`, the intent check runs once on the plan',
    )
    expect(flat(onlySpec2)).toContain(
      "When the second spec step has written this ticket's only spec to `WORKDIR/01-spec.md`",
    )
    expect(flat(onlySpec2)).toContain('goes back to the second spec step')
    // Both spec steps off: nothing to check on the plan.
    for (const preset of ['maximum', 'standard'] as const) {
      const none = render(preset, 'mid', { steps: { spec: { enabled: false }, spec2: { enabled: false } } })
      expect(flat(none), preset).not.toContain('On the plan')
      expect(flat(none), preset).not.toContain('The plan check comes next')
    }
  })

  it('judges a plan ask as the spec reads it, and names narrow readings with the spec line', () => {
    const text = flat(agentFile())
    expect(text).toContain('the spec reads it as the human asked')
    expect(text).toContain('read narrowly')
    expect(text).toContain('cites the spec line or reading')
    expect(text).toContain('never `not checked`')
  })
})

describe('the preview-off intent Does carries the plan run only when a spec runs', () => {
  const plan =
    "After the spec is complete and before anything is built it also runs once on the plan's readings."
  const off = { steps: { preview: { enabled: false } } }
  it('includes the plan sentence when a spec runs and omits it when none does', () => {
    for (const [name, preset, complexity, tweak] of [
      ['Standard mid', 'standard', 'mid', off],
      ['Thorough mid', 'thorough', 'mid', off],
      ['Maximum mid', 'maximum', 'mid', off],
      [
        'Maximum mid, first spec off (spec2 only)',
        'maximum',
        'mid',
        { steps: { preview: { enabled: false }, spec: { enabled: false } } },
      ],
      [
        'Standard mid, spec off',
        'standard',
        'mid',
        { steps: { preview: { enabled: false }, spec: { enabled: false } } },
      ],
    ] as const) {
      const text = flat(render(preset, complexity, tweak as PresetTweak))
      if (name === 'Standard mid, spec off') expect(text, name).not.toContain(plan)
      else expect(text, name).toContain(plan)
    }
    for (const [name, preset, complexity, tweak] of [
      ['Light mid', 'light', 'mid', off],
      ['Standard low', 'standard', 'low', off],
      ['Light mid preview on', 'light', 'mid', undefined],
      ['Standard mid, spec off, preview on', 'standard', 'mid', { steps: { spec: { enabled: false } } }],
      [
        'Maximum mid, both specs off',
        'maximum',
        'mid',
        { steps: { preview: { enabled: false }, spec: { enabled: false }, spec2: { enabled: false } } },
      ],
    ] as const) {
      expect(flat(render(preset, complexity, tweak as PresetTweak | undefined)), name).not.toContain(plan)
    }
  })
})

describe('the served Summary Does carries Check these first for kinds and mixed defaults', () => {
  it('names the likely push-backs and their evidence in every kind and mixed default summary', () => {
    const wanted =
      "Check these first at the top (the intent check's likely push-backs, up to three, each with its evidence: a screenshot on a UI result, a file line or excerpt otherwise)"
    for (const [name, w] of [
      ['writing', resolve(levelSource(['writing'], 'writing', 'standard'), undefined, 'mid')],
      [
        'writing+software',
        resolve(levelSource(['writing', 'software'], 'writing', 'standard'), undefined, 'mid'),
      ],
    ] as const) {
      const text = renderText(w, { source: 'project', projectPreset: 'standard', ticketId: null })
      const summary = flat(text.split(/^## \d+\. /m).find((part) => part.startsWith('Summary ')) ?? '')
      expect(summary, name).toContain(wanted)
    }
  })
})

describe('the intent return budget rule matches the review step in every preset', () => {
  const section = (text: string, label: string) =>
    flat(text.split(/^## \d+\. /m).find((part) => part.startsWith(`${label} `)) ?? '')
  const handoffOf = (sectionText: string) =>
    sectionText.slice(
      sectionText.indexOf('Hand-off: ') + 'Hand-off: '.length,
      sectionText.indexOf(' How it runs:'),
    )
  it('keeps Light and Standard outside the round budget, and Thorough and Maximum on the round budget, with preview on and off', () => {
    for (const preset of ['light', 'standard', 'thorough', 'maximum'] as const) {
      for (const [mode, tweak] of [
        ['preview on', undefined],
        ['preview off', { steps: { preview: { enabled: false } } }],
      ] as const) {
        const text = render(preset, 'mid', tweak as PresetTweak | undefined)
        const at = `${preset} ${mode}`
        const intent = section(text, 'Intent check')
        const handoff = handoffOf(intent)
        const review = section(text, 'Review')
        if (preset === 'light' || preset === 'standard') {
          expect(handoff, at).toContain(
            'goes back to the build step, the gate and one more review, outside the round budget',
          )
          expect(handoff, at).not.toContain('an ordinary round of the budget')
          expect(review, at).toContain('is outside this budget')
          expect(review, at).not.toContain('This is the budget rule in this workflow')
        } else {
          expect(handoff, at).toContain('an ordinary round of the budget in this workflow')
          expect(handoff, at).not.toContain('one more review, outside the round budget')
          expect(review, at).toContain('This is the budget rule in this workflow')
          expect(review, at).toContain(
            "replaces the intent step's rule that a `does not match` is outside the budget",
          )
        }
        // Custom workflows copied from any preset keep the same rule in their handoff and review step.
        const custom = resolve(
          customSource({ id: 'custom-abcdef0123', name: 'Copy', base: preset }),
          { steps: { preview: { enabled: false } } },
          'mid',
        )
        const customText = renderText(custom, {
          source: 'project',
          projectPreset: custom.preset,
          ticketId: null,
        })
        const customHandoff = handoffOf(section(customText, 'Intent check'))
        const customReview = section(customText, 'Review')
        if (preset === 'light' || preset === 'standard') {
          expect(customHandoff, `${at} custom`).toContain(
            'goes back to the build step, the gate and one more review, outside the round budget',
          )
          expect(customReview, `${at} custom`).toContain('is outside this budget')
          expect(customReview, `${at} custom`).not.toContain('This is the budget rule in this workflow')
        } else {
          expect(customHandoff, `${at} custom`).toContain('an ordinary round of the budget in this workflow')
          expect(customReview, `${at} custom`).toContain('This is the budget rule in this workflow')
        }
      }
    }
  })
})

describe('a workflow with no spec step never promises a plan check', () => {
  const planSentence = 'After the spec and before anything is built it also runs once on the plan'
  it('drops the plan sentence from the served intent Does line whenever no spec step runs', () => {
    for (const [name, preset, complexity, tweak] of [
      ['Light mid', 'light', 'mid', undefined],
      ['Standard mid spec off', 'standard', 'mid', { steps: { spec: { enabled: false } } }],
      ['Standard low', 'standard', 'low', undefined],
      ['Thorough low', 'thorough', 'low', undefined],
    ] as const) {
      const text = flat(render(preset, complexity, tweak as PresetTweak | undefined))
      expect(text, name).not.toContain(planSentence)
      expect(text, name).not.toContain('On the plan, once after the spec')
    }
  })
  it('keeps the plan sentence where a spec runs (both kinds of Maximum included)', () => {
    for (const [name, preset, complexity, tweak] of [
      ['Standard mid', 'standard', 'mid', undefined],
      ['Thorough mid', 'thorough', 'mid', undefined],
      ['Maximum mid', 'maximum', 'mid', undefined],
      [
        'Maximum mid spec off (spec2 is the only spec)',
        'maximum',
        'mid',
        { steps: { spec: { enabled: false } } },
      ],
    ] as const) {
      const text = flat(render(preset, complexity, tweak as PresetTweak | undefined))
      expect(text, name).toContain(planSentence)
      expect(text, name).toContain('On the plan, once after the spec is complete')
    }
  })
})

describe('the round-end intent check is driven like every result check', () => {
  it('names the browser script, the four-view drive, the four statuses and not checked when preview runs', () => {
    for (const preset of ['thorough', 'maximum'] as const) {
      const text = flat(render(preset, 'mid'))
      expect(text, preset).toContain('the ready browser script `WORKDIR/intent-drive.mjs`')
      expect(text, preset).toContain('desktop and phone width, light and dark, the feature once')
      expect(text, preset).toContain(
        'without that drive its verdict is `not checked`, never `matches`, and you fix the handoff and rerun (not a builder return)',
      )
      expect(text, preset).toContain(
        'the four statuses (`done as asked`, `done differently (<how>)`, `not done`, `cannot judge from the result`)',
      )
      expect(text, preset).toContain('up to three likely push-backs with their evidence')
      expect(text, preset).toContain(
        'prepares the ready browser script (`WORKDIR/intent-drive.mjs`) and hands it with the preview URL and screenshots',
      )
      expect(text, preset).toContain(
        'reuse it and the ready browser script `WORKDIR/intent-drive.mjs` prepared for that check',
      )
    }
    // The old round-end wording that said only "the preview and screenshots of that head, the diff... nothing else".
    const thorough = flat(render('thorough', 'mid'))
    expect(thorough).not.toContain(
      "the preview and screenshots of that head, the diff, the human's own words; nothing else",
    )
    expect(flat(render('maximum', 'mid'))).toContain(
      'the ready browser script `WORKDIR/intent-drive.mjs` prepared and handed to it',
    )
    expect(flat(render('maximum', 'mid'))).toContain(
      'without that drive `not checked`, never `matches`, fixed and re-run',
    )
  })

  it('when preview is off, the ticket agent provides the app and script for a remote round-end check', () => {
    for (const preset of ['thorough', 'maximum'] as const) {
      const text = flat(render(preset, 'mid', { steps: { preview: { enabled: false } } }))
      expect(text, preset).toContain(
        'The preview step is skipped for this ticket, so there is no preview: on a UI ticket the ticket agent starts the running app from the worktree on a free port from `PORTS` with a copy of the data (never the live data), writes the ready browser script `WORKDIR/intent-drive.mjs`',
      )
      expect(text, preset).toContain(
        'hands the check that URL, the script and its screenshots, keeping the app running for the check and stopping it by PID afterwards; without that drive the verdict is `not checked`, never `matches`',
      )
      expect(text, preset).toContain('Non-UI tickets need no browser drive.')
      expect(text, preset).not.toContain(
        "the review's own screenshots, the diff, the human's own words; nothing else",
      )
    }
    expect(flat(render('maximum', 'mid', { steps: { preview: { enabled: false } } }))).toContain(
      'on a UI ticket the ticket agent starts the app from the worktree and writes `WORKDIR/intent-drive.mjs` as the intent step says',
    )
  })
})

describe('the fourth status keeps the intent counts adding up', () => {
  it('lists the four statuses and the sum in the agent, the template and the workflow', () => {
    const statuses = ['done as asked', 'done differently', 'not done', 'cannot judge from the result']
    for (const [name, text] of [
      ['agent', agentFile()],
      ['template', intentTemplate()],
      ['workflow', workflowFile('intent.md')],
    ] as const) {
      const t = flat(text)
      for (const status of statuses) expect(t, `${name}: ${status}`).toContain(status)
      expect(t, `${name}: sum`).toContain('asks = doneAsAsked + doneDifferently + notDone + cannotJudge')
    }
    expect(flat(intentTemplate())).toContain('`cannotJudge`')
    expect(flat(intentTemplate())).toContain('`pushbacks`')
  })

  it('never lets an ask sit without a status, so an unjudged ask is counted', () => {
    const text = flat(agentFile())
    expect(text).toContain('Every ask gets exactly one of these four statuses')
    expect(text).toContain('Use it rather than leaving an ask without a status')
    expect(text).toContain('a process ask or a later step')
  })
})
