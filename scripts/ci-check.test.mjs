import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterAll, describe, expect, it } from 'vitest'

import { comparePartsToSuite, main, testsOf } from './ci-check.mjs'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-check-test-'))
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }))

/** Runs the command line, and answers its exit code and what it printed. */
function run(argv, env = {}) {
  const out = []
  const err = []
  const code = main(argv, { env, out: (line) => out.push(line), err: (line) => err.push(line) })
  return { code, out: out.join('\n'), err: err.join('\n') }
}

/** A Playwright JSON report with these tests, each `line title`, one describe deep. */
const report = (...tests) => ({
  suites: [
    {
      title: 'a.spec.ts',
      specs: [],
      suites: [
        {
          title: 'Outer',
          specs: tests.map((test) => {
            const [line, title] = test.split(' ')
            return {
              title,
              file: 'a.spec.ts',
              line: Number(line),
              column: 3,
              tests: [{ projectName: 'e2e' }],
            }
          }),
        },
      ],
    },
  ],
  stats: { duration: 90_000 },
})
let files = 0
function write(content) {
  const file = path.join(scratch, `${++files}.json`)
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content))
  return file
}

describe('jobs', () => {
  const jobs = ['quick-checks', 'build', 'e2e']
  const needs = (over) => ({
    NEEDS: JSON.stringify({
      'quick-checks': { result: 'success' },
      build: { result: 'success' },
      e2e: { result: 'success' },
      ...over,
    }),
  })

  it('passes when every job succeeded', () => {
    expect(run(['jobs', ...jobs], needs({})).code).toBe(0)
  })

  for (const job of jobs)
    for (const result of ['failure', 'cancelled', 'skipped'])
      it(`fails when ${job} is ${result}, and says so`, () => {
        const { code, err } = run(['jobs', ...jobs], needs({ [job]: { result } }))
        expect(code).toBe(1)
        expect(err).toBe(`::error::${job}: ${result}`)
      })

  it('fails when a job it is told of is not in the results, or there are no results', () => {
    expect(run(['jobs', ...jobs], needs({ e2e: undefined })).code).toBe(1)
    expect(run(['jobs', ...jobs], {}).code).toBe(1)
    expect(run(['jobs', ...jobs], { NEEDS: 'not json' }).code).toBe(1)
  })

  it('fails on a job in the results it was not told of', () => {
    expect(run(['jobs', ...jobs], needs({ later: { result: 'failure' } })).code).toBe(1)
  })
})

describe('tests', () => {
  const suite = write(report('1 one', '2 two', '3 three'))

  it('passes when the parts together are the suite, and writes each part to the summary', () => {
    const summary = path.join(scratch, 'summary.md')
    const { code, out } = run(['tests', suite, write(report('1 one', '2 two')), write(report('3 three'))], {
      GITHUB_STEP_SUMMARY: summary,
    })
    expect(code).toBe(0)
    expect(out).toBe('3 tests in the suite, 3 in 2 parts: 0 missing, 0 repeated, 0 not listed')
    expect(fs.readFileSync(summary, 'utf8')).toContain('| 1 | 2 | 1.5 min |\n| 2 | 1 | 1.5 min |')
  })

  it('fails on a test in no part, in two parts, and in no list', () => {
    const missing = run(['tests', suite, write(report('1 one')), write(report('3 three'))])
    expect(missing.code).toBe(1)
    expect(missing.err).toBe('::error::in no part: [e2e] a.spec.ts:2:3 › Outer › two')
    const repeated = run(['tests', suite, write(report('1 one', '2 two')), write(report('2 two', '3 three'))])
    expect(repeated.code).toBe(1)
    expect(repeated.err).toBe(
      '::error::in more than one part: [e2e] a.spec.ts:2:3 › Outer › two (parts 1, 2)',
    )
    const unlisted = run(['tests', suite, write(report('1 one', '2 two', '3 three', '4 four'))])
    expect(unlisted.code).toBe(1)
    expect(unlisted.err).toContain("not in the suite's list: [e2e] a.spec.ts:4:3 › Outer › four")
  })

  it('fails when a part has no usable report, and names the part', () => {
    for (const bad of [path.join(scratch, 'none.json'), write('{"suites": ['), write({})]) {
      const { code, err } = run(['tests', suite, write(report('1 one', '2 two', '3 three')), bad])
      expect(code).toBe(1)
      expect(err).toContain('part 2 has no usable report')
    }
  })

  it('fails when the list of the suite is missing or empty', () => {
    const part = write(report('1 one'))
    expect(run(['tests', path.join(scratch, 'none.json'), part]).code).toBe(1)
    expect(run(['tests', write({ suites: [] }), part]).code).toBe(1)
  })

  it('counts the same title in two projects as two tests', () => {
    const both = report('1 one')
    both.suites[0].suites[0].specs[0].tests.push({ projectName: 'board-runs' })
    expect(testsOf(both)).toHaveLength(2)
    expect(comparePartsToSuite(testsOf(both), [testsOf(report('1 one'))]).missing).toHaveLength(1)
  })
})

it('refuses a command line it does not know', () => {
  expect(run([]).code).toBe(2)
  expect(run(['jobs']).code).toBe(2)
  expect(run(['tests', 'suite.json']).code).toBe(2)
})

// The workflow around the script: what a later change to it could break without any run turning red.
describe('ci.yml', () => {
  const text = fs
    .readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'ci.yml'), 'utf8')
    .replaceAll('\r', '')
  /** Each job's lines, by its name. */
  const jobs = Object.fromEntries(
    text
      .slice(text.indexOf('\njobs:\n'))
      .split(/^ {2}(?=[\w-]+:$)/m)
      .slice(1)
      .map((block) => [block.slice(0, block.indexOf(':')), block]),
  )

  it('runs check always, and reads the result of every job it needs', () => {
    expect(jobs.check).toMatch(/^ {4}if: always\(\)$/m)
    const needs = /^ {4}needs: \[(.+)\]$/m.exec(jobs.check)[1].split(', ')
    expect(needs).toEqual(['quick-checks', 'build', 'e2e'])
    expect(jobs.check).toContain(`run: node scripts/ci-check.mjs jobs ${needs.join(' ')}\n`)
  })

  it('has as many parts as the split is made for, and one failing part cancels no other', () => {
    const count = Number(/^ {2}E2E_PARTS: (\d+)$/m.exec(text)[1])
    const parts = /^ {8}part: \[(.+)\]$/m.exec(jobs.e2e)[1].split(', ').map(Number)
    expect(parts).toEqual(Array.from({ length: count }, (_, i) => i + 1))
    expect(jobs.e2e).toMatch(/^ {6}fail-fast: false$/m)
  })

  it('replaces the report of a part that is run again, even when the new attempt has none', () => {
    const step = jobs.e2e.indexOf("|| echo '{}' > test-results/results.json")
    expect(step).toBeGreaterThan(jobs.e2e.indexOf('run: pnpm test:e2e'))
    expect(step).toBeLessThan(jobs.e2e.indexOf('name: e2e-results-'))
  })

  it('lets no job that check needs pass when it failed', () => {
    for (const job of ['quick-checks', 'build', 'e2e', 'check'])
      expect(jobs[job], job).not.toMatch(/^ *continue-on-error:/m)
  })
})
