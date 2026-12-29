#!/usr/bin/env node
// What the `check` job of .github/workflows/ci.yml decides, after the jobs it needs: the end-to-end suite
// runs in parts on several machines, and `check` is the one result a pull request is merged on.
//
//   NEEDS='<toJSON(needs)>' node scripts/ci-check.mjs jobs <job>...
//   node scripts/ci-check.mjs tests <suite.json> <results.json>...
//
// - jobs passes only when every named job is in NEEDS and each one's result is `success`. A job that failed,
//   was cancelled or was skipped fails it: GitHub counts a skipped required check as passed, so `check` always
//   runs and says so itself.
// - tests compares the list of the whole suite (`playwright test --list --reporter=json`, made once, beside the
//   build) with the JSON report of each part, given in the order of the parts. It passes only when every part
//   has a report and every listed test is in exactly one of them. A skipped test counts as in its part: the
//   suite skips it itself. In Actions it also writes how long each part took to the job's summary.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const USAGE = `usage:
  NEEDS='<json>' ci-check.mjs jobs <job>...
  ci-check.mjs tests <suite.json> <results.json>...`
/** How many tests of each problem are named; the rest are counted. */
const NAMED = 20

/** Why the jobs `check` needs do not let it pass: one line per job that is not there or did not succeed. */
export function jobProblems(needs, jobs) {
  return [...new Set([...jobs, ...Object.keys(needs)])].flatMap((job) => {
    const result = needs[job]?.result
    if (result === 'success') return []
    return [`${job}: ${result ?? 'it is not among the jobs this one needs'}`]
  })
}

/** Every test of a Playwright JSON report or listing, by project, place and title. */
export function testsOf(report) {
  const tests = []
  const visit = (suite, titles) => {
    for (const spec of suite.specs ?? []) {
      const name = [`${spec.file}:${spec.line}:${spec.column}`, ...titles, spec.title].join(' › ')
      for (const test of spec.tests ?? []) tests.push(`[${test.projectName}] ${name}`)
    }
    for (const child of suite.suites ?? []) visit(child, child.title ? [...titles, child.title] : titles)
  }
  for (const root of report.suites ?? []) visit(root, [])
  return tests
}

/**
 * How the parts differ from the suite: the tests in no part, those in more than one (or twice in one), and
 * those of a part that the suite does not list.
 */
export function comparePartsToSuite(suite, parts) {
  const seen = new Map()
  parts.forEach((tests, i) => {
    for (const test of tests) seen.set(test, [...(seen.get(test) ?? []), i + 1])
  })
  const listed = new Set(suite)
  return {
    missing: [...listed].filter((test) => !seen.has(test)),
    repeated: [...seen]
      .filter(([, at]) => at.length > 1)
      .map(([test, at]) => `${test} (parts ${at.join(', ')})`),
    unlisted: [...seen.keys()].filter((test) => !listed.has(test)),
  }
}

function readReport(file) {
  const report = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (!Array.isArray(report?.suites)) throw new Error('it has no suites list')
  return report
}

function cmdJobs(jobs, io) {
  const problems = jobProblems(JSON.parse(io.env.NEEDS ?? '{}'), jobs)
  for (const problem of problems) io.err(`::error::${problem}`)
  if (problems.length > 0) return 1
  io.out(`passed: ${jobs.join(', ')}`)
  return 0
}

function cmdTests([suiteFile, ...files], io) {
  const suite = testsOf(readReport(suiteFile))
  if (suite.length === 0) throw new Error(`${suiteFile} lists no tests`)
  const problems = []
  const rows = []
  const parts = files.map((file, i) => {
    try {
      const report = readReport(file)
      const tests = testsOf(report)
      rows.push(`| ${i + 1} | ${tests.length} | ${((report.stats?.duration ?? 0) / 60_000).toFixed(1)} min |`)
      return tests
    } catch (err) {
      rows.push(`| ${i + 1} | no report | |`)
      problems.push(`part ${i + 1} has no usable report (${err instanceof Error ? err.message : err})`)
      return []
    }
  })
  // A part with no report says nothing about its tests: they are not named as missing, the part is.
  const { missing, repeated, unlisted } = comparePartsToSuite(suite, parts)
  if (problems.length > 0) problems.push(`${missing.length} of ${suite.length} listed tests are in no report`)
  else for (const test of missing.slice(0, NAMED)) problems.push(`in no part: ${test}`)
  for (const test of repeated.slice(0, NAMED)) problems.push(`in more than one part: ${test}`)
  for (const test of unlisted.slice(0, NAMED)) problems.push(`not in the suite's list: ${test}`)

  const count = parts.reduce((sum, tests) => sum + tests.length, 0)
  const verdict =
    `${suite.length} tests in the suite, ${count} in ${files.length} parts: ` +
    `${missing.length} missing, ${repeated.length} repeated, ${unlisted.length} not listed`
  for (const problem of problems) io.err(`::error::${problem}`)
  io.out(verdict)
  if (io.env.GITHUB_STEP_SUMMARY) {
    const lines = [
      '## End-to-end tests',
      '',
      '| Part | Tests | Time |',
      '| --- | --- | --- |',
      ...rows,
      '',
      verdict,
    ]
    fs.appendFileSync(io.env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`)
  }
  return problems.length > 0 ? 1 : 0
}

/** Runs the command line. io: env, out and err (line writers). Returns the exit code. */
export function main(argv, io = {}) {
  const run = {
    env: io.env ?? process.env,
    out: io.out ?? ((line) => console.log(line)),
    err: io.err ?? ((line) => console.error(line)),
  }
  const [command, ...rest] = argv
  try {
    if (command === 'jobs' && rest.length > 0) return cmdJobs(rest, run)
    if (command === 'tests' && rest.length > 1) return cmdTests(rest, run)
  } catch (err) {
    run.err(`::error::ci-check: ${err instanceof Error ? err.message : err}`)
    return 1
  }
  run.err(USAGE)
  return 2
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2))
}
