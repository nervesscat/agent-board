import fs from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

// The review's words, defined once here. Every agent file, run-report template and skill names them from this set:
// a word of one of these kinds that a text uses and this set does not hold is a disagreement, and so is a word
// the set holds that no text uses any more.

/** The severity scale refute rates a reproduced finding on, lowest last to read as written. */
const SEVERITY = ['major', 'medium', 'minor'] as const
/** The verdicts refute gives each candidate. */
const VERDICT = ['REPRODUCED', 'TRACED', 'REFUTED', 'DEPENDS ON INTENT'] as const
/** The result of one acceptance criterion. */
const CRITERION = ['PASS', 'FAIL', 'UNVERIFIED'] as const
/** The files a review writes (the numbered run files, and the round's and the run's own files). */
const RUN_FILES = [
  '00-context.md',
  '00-diff.patch',
  '00-diff-full.patch',
  '00-diff-base.patch',
  '00-env.md',
  '00-focus.md',
  '00-head-base.txt',
  '00-status-base.txt',
  '00-untracked-base.txt',
  '00-working.patch',
  '01-spec.md',
  '02-build.md',
  '02-verification.md',
  '03-all-candidates.md',
  '03-candidates.md',
  '03-candidates-b.md',
  '03-candidates-c.md',
  '03-hunt-notes.md',
  '03-hunt-notes-b.md',
  '03-hunt-notes-c.md',
  '04-verdicts.md',
  '05-merge.md',
  'depth.md',
  'review.md',
  'summary.md',
  'plan.md',
] as const

// Words that could be used for the same kind of thing in a text. A word here that is not in the canonical set
// is a disagreement wherever a text uses it in that kind's sense.
const SEVERITY_POOL = [...SEVERITY, 'critical', 'severe', 'trivial', 'moderate', 'serious', 'low', 'high']
const VERDICT_POOL = [
  ...VERDICT,
  'CONFIRMED',
  'PLAUSIBLE',
  'DISMISSED',
  'REJECTED',
  'UNCONFIRMED',
  'VALID',
  'INVALID',
]
const CRITERION_POOL = [...CRITERION, 'PARTIAL', 'PENDING', 'SKIPPED', 'BLOCKED']

const flatten = (text: string) => text.replace(/\s+/g, ' ').trim()

const reviewDir = path.join(import.meta.dirname, 'skill', 'review')
const files = [
  ...fs.readdirSync(path.join(reviewDir, 'agents')).map((f) => path.join(reviewDir, 'agents', f)),
  ...fs.readdirSync(path.join(reviewDir, 'run-reports')).map((f) => path.join(reviewDir, 'run-reports', f)),
  ...fs.readdirSync(path.join(reviewDir, 'skills')).map((d) => path.join(reviewDir, 'skills', d, 'SKILL.md')),
]
const texts = files.map(
  (f) => [path.relative(reviewDir, f), fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n')] as const,
)

/** The lines of every text, as `file` and `line`, but not the effort, complexity and depth lines: their low and high are levels of effort. */
const lines = (exclude?: RegExp) =>
  texts.flatMap(([name, text]) =>
    text.split('\n').flatMap((line) => (exclude?.test(line) ? [] : [{ name, line }])),
  )

const wordsOf = (pool: readonly string[], line: string) => {
  const found: string[] = []
  for (const word of pool) {
    const re = new RegExp(`(?<![\\w-])${word.replace(' ', '\\s+')}(?![\\w-])`)
    if (re.test(line)) found.push(word)
  }
  return found
}

describe('the review’s words come from one set, in every agent file, run-report template and skill', () => {
  it('uses only the canonical severity words where it rates a finding', () => {
    const offenders: string[] = []
    for (const [name, text] of texts) {
      // Unambiguous severity words: never anything but the canonical set, anywhere.
      for (const word of SEVERITY_POOL.filter((w) => !['low', 'high', ...SEVERITY].includes(w)))
        if (wordsOf([word], text).length)
          offenders.push(`${name}: \`${word}\` is not a severity word of the set`)
      // low and high are severity words only in a paragraph that rates findings; effort, complexity and depth say them too.
      for (const paragraph of text.split(/\n\s*\n/)) {
        if (/effort|complexity|depth|\bmid\b|\bmax\b/i.test(paragraph)) continue
        if (!/severity|scale|\bmajor\b|\bmedium\b|\bminor\b/i.test(paragraph)) continue
        for (const word of ['low', 'high'])
          if (wordsOf([word], paragraph).length)
            offenders.push(
              `${name}: \`${word}\` where a finding is rated: ${flatten(paragraph).slice(0, 90)}`,
            )
      }
    }
    expect(offenders).toEqual([])
  })

  it('uses only the canonical verdict words, and no other verdict word in capitals', () => {
    const offenders = lines().flatMap(({ name, line }) =>
      wordsOf(VERDICT_POOL, line)
        .filter((w) => !(VERDICT as readonly string[]).includes(w))
        .map((w) => `${name}: ${w} in: ${line.trim().slice(0, 100)}`),
    )
    expect(offenders).toEqual([])
  })

  it('uses only the canonical criterion words', () => {
    const offenders = lines().flatMap(({ name, line }) =>
      wordsOf(CRITERION_POOL, line)
        .filter((w) => !(CRITERION as readonly string[]).includes(w))
        .map((w) => `${name}: ${w} in: ${line.trim().slice(0, 100)}`),
    )
    expect(offenders).toEqual([])
  })

  it('names only the canonical review files, and each canonical word is used by some text', () => {
    const named = new Set<string>()
    const offenders: string[] = []
    for (const [name, text] of texts)
      for (const m of text.matchAll(
        /(?<![\w.-])(\d\d-[a-z0-9-]+\.(?:md|patch|txt)|review\.md|summary\.md|depth\.md|plan\.md)(?![\w-])/g,
      )) {
        named.add(m[1]!)
        if (!(RUN_FILES as readonly string[]).includes(m[1]!)) offenders.push(`${name} names ${m[1]}`)
      }
    expect(offenders).toEqual([])
    // A canonical name nothing names any more is stale, and is removed from the set above.
    for (const f of [
      '01-spec.md',
      '02-verification.md',
      '04-verdicts.md',
      'review.md',
      'summary.md',
      '00-env.md',
    ])
      expect(named, f).toContain(f)
    const all = texts.map(([, t]) => t).join('\n')
    for (const word of [...SEVERITY, ...VERDICT, ...CRITERION])
      expect(all, word).toMatch(new RegExp(`(?<![\\w-])${word.replace(' ', '\\s+')}(?![\\w-])`))
  })
})

// The texts the review's patches, probes and result lines are named in: the review's own files (above), its report
// template, the workflow steps that brief or run the review, and the default agents the board serves.
const readText = (file: string) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n')
const workflowDir = path.join(import.meta.dirname, 'skill', 'workflow')
const served: (readonly [string, string])[] = [
  ...texts,
  [
    'skills/feature-review/report-template.md',
    readText(path.join(reviewDir, 'skills', 'feature-review', 'report-template.md')),
  ],
  ...fs
    .readdirSync(workflowDir)
    .filter((f) => f.endsWith('.md'))
    .map((f) => [`workflow/${f}`, readText(path.join(workflowDir, f))] as const),
  ['defaultAgents.ts', readText(path.join(import.meta.dirname, 'defaultAgents.ts'))],
]
const textOf = (name: string) => {
  const found = served.find(([n]) => n === name)
  if (!found) throw new Error(`no served text ${name}`)
  return found[1]
}

/** The one form of a patch's name: the hunt's candidate number with the candidates file's suffix, in the review folder. */
const PATCH_NAME = /^(?:<suffix>|b-|c-)?C(?:<n>|\d+)\.patch$/
/** The output lines a phase returns, as their field names in order. */
const fieldsOf = (block: string) =>
  block
    .split('\n')
    .map((line) => line.match(/^([A-Z]+):/)?.[1])
    .filter((f): f is string => f !== undefined)
/** The first fenced block under a text's `## Output` heading. */
const outputBlock = (name: string) => {
  const after = textOf(name).split('## Output')[1]
  if (after === undefined) throw new Error(`${name} has no Output section`)
  return after.match(/```\n([\s\S]*?)```/)![1]!
}

describe('a patch is named one way in every served text', () => {
  it('names a patch file only as patches/<suffix>C<n>.patch, and the folder only as patches/', () => {
    const offenders = served.flatMap(([name, text]) =>
      [...text.matchAll(/patches\/([\w<>.-]*)/g)]
        .filter((m) => m[1] !== '' && !PATCH_NAME.test(m[1]!))
        .map((m) => `${name}: patches/${m[1]}`),
    )
    expect(offenders).toEqual([])
  })

  it('names no other patch file in a served text (the run files 00-*.patch aside)', () => {
    const offenders = served.flatMap(([name, text]) =>
      [...text.matchAll(/[\w<>-]*\.patch\b/g)]
        .filter((m) => !m[0].startsWith('00-') && !text.slice(0, m.index).endsWith('patches/'))
        .map((m) => `${name}: ${m[0]}`),
    )
    expect(offenders).toEqual([])
  })

  it('gives the report template, the hunt, the fix-pass brief and the light review the same form', () => {
    for (const name of [
      'skills/feature-review/report-template.md',
      'agents/feature-review-hunt.md',
      'agents/todo-review-ticket.md',
      'workflow/review.light.md',
    ])
      expect(textOf(name), name).toMatch(/patches\/(?:<suffix>|b-|c-)?C(?:<n>|\d+)\.patch/)
  })
})

describe('a probe is kept in WORKDIR/probes/ in every served text', () => {
  it('names every probes/ folder with its WORKDIR in front', () => {
    const offenders = served.flatMap(([name, text]) =>
      [...text.matchAll(/probes\//g)]
        .filter((m) => !text.slice(0, m.index).endsWith('WORKDIR/'))
        .map((m) => `${name}: ${flatten(text.slice(m.index - 30, m.index + 12))}`),
    )
    expect(offenders).toEqual([])
  })

  it('says in one sentence each which folder the review agents keep probes in and which the ticket keeps', () => {
    const hunt = flatten(textOf('agents/feature-review-hunt.md'))
    expect(hunt).toContain(
      "the review's folder is `WORKDIR` for the review agents, and every probe they keep goes to its `WORKDIR/probes/`",
    )
    expect(hunt).toContain('(`RUN/t<TICKET>/`) is `WORKDIR` for the gate and the builder')
  })
})

describe('the output a phase returns or writes is named the same in every text that reads it', () => {
  const NINE = ['STATUS', 'TICKET', 'VERDICT', 'ROUNDS', 'DEPTH', 'PR', 'PREVIEW', 'BLOCKER', 'NOTES']
  const EIGHT = ['STATUS', 'VERDICT', 'CHECKS', 'COUNTS', 'SHA', 'REVIEW', 'SUMMARY', 'NOTES']

  it('the ticket agent returns the nine lines its Output section names, and the todo-review skill reads the same nine', () => {
    expect(fieldsOf(outputBlock('agents/todo-review-ticket.md'))).toEqual(NINE)
    const read = flatten(textOf('skills/todo-review/SKILL.md')).match(/returns nine lines \(([^)]*)\)/)![1]!
    expect([...read.matchAll(/`([A-Z]+)`/g)].map((m) => m[1])).toEqual(NINE)
  })

  it('the runner returns the eight lines its Output section names, the description says eight, and the review-queue skill reads the same eight', () => {
    expect(fieldsOf(outputBlock('agents/feature-review-runner.md'))).toEqual(EIGHT)
    const description = textOf('agents/feature-review-runner.md').match(/^description: "(.*)"$/m)![1]!
    expect(description).toMatch(/returns a fixed eight-line summary/)
    const read = flatten(textOf('skills/review-queue/SKILL.md')).match(/returns eight lines \(([^)]*)\)/)![1]!
    expect([...read.matchAll(/`([A-Z]+)`/g)].map((m) => m[1])).toEqual(EIGHT)
  })

  it('the verification table has the same columns in the verify agent and in the report template', () => {
    const header = (text: string) => text.split('\n').find((l) => l.startsWith('| # | Criterion'))
    expect(header(textOf('skills/feature-review/report-template.md'))).toBe(
      header(textOf('agents/feature-review-verify.md')),
    )
  })

  it('a reproduced and a traced finding give the shared fields in the same order', () => {
    const report = textOf('skills/feature-review/report-template.md')
    const section = (from: string, to: string) => report.split(from)[1]!.split(to)[0]!
    const labels = (text: string) =>
      [...text.matchAll(/^- ([A-Za-z][A-Za-z ]*?):/gm)]
        .map((m) => m[1]!)
        .filter((l) => ['Stability', 'Patch', 'Fix pass'].includes(l))
    const reproduced = labels(section('## Reproduced findings', '## Traced findings'))
    const traced = labels(section('## Traced findings', '## Verification of acceptance criteria'))
    expect(traced).toEqual(reproduced)
  })

  it('the Refutation line of the report template gives the single-reviewer value the skill writes', () => {
    expect(flatten(textOf('skills/feature-review/SKILL.md'))).toContain(
      '`Refutation: none (single reviewer)`',
    )
    expect(textOf('skills/feature-review/report-template.md')).toMatch(
      /^- Refutation: .*none \(single reviewer\)$/m,
    )
  })
})
