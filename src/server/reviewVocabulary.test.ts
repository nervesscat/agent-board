import fs from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

// The review's words, defined once here. Every agent file, run-report template and skill names them from this set:
// a word of one of these kinds that a text uses and this set does not hold is a disagreement, and so is a word
// the set holds that no text uses any more.

/** The severity scale refute rates a confirmed finding on, lowest last to read as written. */
const SEVERITY = ['major', 'medium', 'minor'] as const
/** The verdicts refute gives each candidate. */
const VERDICT = ['CONFIRMED', 'PLAUSIBLE', 'REFUTED', 'DEPENDS ON INTENT'] as const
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
const VERDICT_POOL = [...VERDICT, 'DISMISSED', 'REJECTED', 'UNCONFIRMED', 'VALID', 'INVALID']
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
