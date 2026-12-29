#!/usr/bin/env node
// The flake ledger: which end-to-end tests flaked (failed, then passed on retry) or failed outright in
// each CI run, and the quarantine list (e2e/quarantine.json, docs/flaky-tests.md) that holds the tests
// which flake too often.
//
//   node scripts/flake-ledger.mjs extract <results.json>... <out-dir>
//   node scripts/flake-ledger.mjs ledger [--runs M] [--repo owner/name] [--from <dir>]
//   node scripts/flake-ledger.mjs quarantine [--runs M] [--flakes N] [--write] [--repo owner/name] [--from <dir>]
//
// - extract reads one run's Playwright JSON report, or the report of each part of a run that was split over
//   machines, and writes <out-dir>/flakes.json:
//   { complete, flaky: [{ file, title }], failed: [{ file, title }], ran: [{ file, title }] }. ran lists
//   every test that has a result in the run (all but the skipped ones), so a test in none of the three
//   lists did not run. A report that is missing, cut short (the run ended before the report was written)
//   or records errors (Playwright's errors: global setup or config failures, a run that ended before any
//   test ran) gives complete: false and empty lists, with a warning; the command exits 0 either way.
//   A report with no errors is complete even when it holds no test results (a run with no tests). A split
//   run is complete only when every one of its reports is.
// - ledger and quarantine read the last M completed `ci.yml` runs (default 20): each run's e2e-flakes
//   artifact (the check job) and e2e-quarantine-flakes artifact (the quarantine job), through `gh`, which
//   is only read here: `gh repo view`, `gh run list` and `gh run download`. --from <dir> reads a folder of
//   downloaded runs instead: <dir>/<run-id>/flakes.json and <dir>/<run-id>/quarantine/flakes.json.
// - quarantine adds a test to e2e/quarantine.json when it was flaky in N runs of the window (default 3).
//   Only a flaky run counts: a test that failed outright never does. It is a dry run unless --write. A
//   candidate is added only when its file is under e2e/ and it names exactly one test in the current suite,
//   as `playwright test --list` lists it (no server starts and no test runs); a candidate that names none
//   (renamed), several (ambiguous), or a test with a title segment containing ' › ' is skipped with a line.
//   An entry matches a test by its space-joined grep text, so ' › ' counts as a space. A run whose
//   flakes.json is unreadable or has a malformed flaky or failed list is skipped with a warning.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

export const DEFAULT_RUNS = 20
export const DEFAULT_FLAKES = 3
/** The folder the Playwright suite lives in, relative to the repo root: report files are relative to it. */
const TEST_DIR = 'e2e'
const CHECK_ARTIFACT = 'e2e-flakes'
const QUARANTINE_ARTIFACT = 'e2e-quarantine-flakes'
const FLAKES_FILE = 'flakes.json'
/** Between the describe titles and the test title of a test in a list (the quarantine list's title and the ledger's). */
const SEPARATOR = ' › '
const QUARANTINE_FOLDER = 'quarantine'
const RUN_FIELDS = 'databaseId,headBranch,headSha,conclusion,createdAt'
const QUARANTINE_FIELDS = ['file', 'title', 'added', 'flakes', 'runs', 'note']
const USAGE = `usage:
  flake-ledger.mjs extract <results.json>... <out-dir>
  flake-ledger.mjs ledger [--runs M] [--repo owner/name] [--from <dir>]
  flake-ledger.mjs quarantine [--runs M] [--flakes N] [--write] [--repo owner/name] [--from <dir>]`

/** Runs `gh` with the given arguments and returns its stdout; throws (with .stderr) when gh fails. */
export function realGh(args) {
  return execFileSync('gh', args, {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

const byFileThenTitle = (a, b) =>
  a.file < b.file ? -1 : a.file > b.file ? 1 : a.title < b.title ? -1 : a.title > b.title ? 1 : 0
const keyOf = (file, title) => `${file}\n${title}`
/** The key an entry is matched by: the file and the title with each ' › ' read as a space, the config's grep text. */
const grepKeyOf = (file, title) => keyOf(file, title.replaceAll(SEPARATOR, ' '))
/** The config's quarantine grep for one entry (grepOf in playwright.config.ts): a tag may follow any segment. */
const TAGS = '(?: @\\S+)*'
const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const grepOfEntry = (entry) =>
  new RegExp(
    `^\\S+ ${[path.posix.relative(TEST_DIR, entry.file), ...entry.title.split(SEPARATOR)].map(escapeRe).join(`${TAGS} `)}${TAGS}$`,
  )

/** Whether an entry's grep matches a row's test, the way Playwright's grep text does (the file, then the titles). */
const grepMatches = (entry, row) =>
  grepOfEntry(entry).test(
    ['e2e', path.posix.relative(TEST_DIR, row.file), ...row.title.split(SEPARATOR)].join(' '),
  )

/**
 * Calls back once per spec of a Playwright JSON report with the spec's file as the quarantine list names it
 * (from e2e/), its segments (the describe titles, then the spec title) and the spec.
 */
function forEachSpec(report, callback) {
  const visit = (suite, titles) => {
    for (const spec of suite.specs ?? []) {
      callback(path.posix.join(TEST_DIR, spec.file ?? suite.file ?? ''), [...titles, spec.title], spec)
    }
    // An untitled describe adds no segment: Playwright's grep text has none for it, so neither does the entry's title.
    for (const child of suite.suites ?? []) visit(child, child.title ? [...titles, child.title] : titles)
  }
  // A root suite is a file: its title is the file, which is not part of the test's title.
  for (const root of report.suites ?? []) visit(root, [])
}

/**
 * The flaky, the outright failed and the ran tests of a Playwright JSON report, one entry per file and title.
 * A skipped test has no result of its own in the run, so it is not in ran.
 */
export function flakesFromReport(report) {
  const flaky = new Map()
  const failed = new Map()
  const ran = new Map()
  forEachSpec(report, (file, segments, spec) => {
    const title = segments.join(SEPARATOR)
    for (const test of spec.tests ?? []) {
      if (test.status !== 'skipped') ran.set(keyOf(file, title), { file, title })
      if (test.status === 'flaky') flaky.set(keyOf(file, title), { file, title })
      else if (test.status === 'unexpected') failed.set(keyOf(file, title), { file, title })
    }
  })
  const sorted = (map) => [...map.values()].sort(byFileThenTitle)
  return { flaky: sorted(flaky), failed: sorted(failed), ran: sorted(ran) }
}

/** Every test of a Playwright JSON listing, skipped or not, as { file, segments }: the current suite. */
export function listedTests(listing) {
  const tests = []
  // Playwright lists a test's tags without the '@'; its grep text has them after the titles, with it.
  forEachSpec(listing, (file, segments, spec) =>
    tests.push({ file, segments, tags: (spec.tags ?? []).map((tag) => `@${tag.replace(/^@/, '')}`) }),
  )
  return tests
}

/**
 * Why a candidate cannot be quarantined, or null when it can. It must name exactly one listed test of its file
 * (its segments joined with ' › ' give its title), no segment of that test may contain ' › ', and no other test
 * of the file may match its grep text: the segments joined with spaces, then any number of tags (' @x'), the
 * same match the config's quarantine grep makes.
 */
export function skipReason(row, tests) {
  const inFile = tests.filter((t) => t.file === row.file)
  const named = inFile.filter((t) => t.segments.join(SEPARATOR) === row.title)
  if (named.length === 0) return 'not in the current suite'
  if (named.length > 1) return 'ambiguous with another test in the file'
  const [test] = named
  if (test.segments.some((s) => s.includes(SEPARATOR)))
    return "a title segment contains ' › ' and cannot be quarantined: rename the test"
  // The config's grep lets a tag follow any segment (grepOf in playwright.config.ts), so the match does too.
  const tags = '(?: @\\S+)*'
  const pattern = test.segments.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join(`${tags} `)
  const grepOfText = new RegExp(`^${pattern}${tags}$`)
  if (inFile.some((t) => t !== test && grepOfText.test([...t.segments, ...t.tags].join(' '))))
    return 'ambiguous with another test in the file'
  return null
}

/**
 * The current suite as `playwright test --list --reporter=json` lists it, from the repo root. The listing
 * starts no server and runs no test. Throws when it cannot run.
 */
export function realListTests(repoRoot) {
  const stdout = execFileSync(
    process.execPath,
    [
      path.join(repoRoot, 'node_modules', '@playwright', 'test', 'cli.js'),
      'test',
      '--list',
      '--reporter=json',
    ],
    {
      cwd: repoRoot,
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
      // The quarantine project lists the quarantined tests too, so the ambiguity check sees every test of the file.
      env: { ...process.env, E2E_QUARANTINE: '1' },
    },
  )
  return JSON.parse(stdout)
}

/** One report's flakes, or the problem that makes them unknown. */
function readReport(resultsPath) {
  if (!fs.existsSync(resultsPath))
    return {
      problem: `no test report at ${resultsPath}: the run ended before it was written, so its flakes are unknown`,
    }
  try {
    const report = JSON.parse(fs.readFileSync(resultsPath, 'utf8'))
    if (!Array.isArray(report?.suites)) throw new Error('it has no suites list')
    if (Array.isArray(report.errors) && report.errors.length > 0) {
      const first = report.errors[0]?.message ?? 'no message'
      return {
        problem: `the test report at ${resultsPath} records ${report.errors.length} error(s) (first: ${String(first).split('\n')[0]}): the run did not finish, so its flakes are unknown`,
      }
    }
    return { suites: report.suites, problem: null }
  } catch (err) {
    return {
      problem: `the test report at ${resultsPath} cannot be read (${err instanceof Error ? err.message : err}): its flakes are unknown`,
    }
  }
}

/**
 * Writes <out-dir>/flakes.json for a run's results file, or for the files of all its parts. Returns the result
 * and a problem, if a file was unusable: one part without a report leaves the whole run incomplete.
 */
export function extract(resultsPaths, outDir) {
  const reports = [resultsPaths].flat().map(readReport)
  const problem =
    reports
      .map((report) => report.problem)
      .filter(Boolean)
      .join('; ') || null
  const result = problem
    ? { complete: false, flaky: [], failed: [], ran: [] }
    : { complete: true, ...flakesFromReport({ suites: reports.flatMap((report) => report.suites) }) }
  fs.mkdirSync(outDir, { recursive: true })
  fs.writeFileSync(path.join(outDir, FLAKES_FILE), `${JSON.stringify(result, null, 2)}\n`)
  return { ...result, problem }
}

const isTestEntry = (t) =>
  Boolean(t) && typeof t === 'object' && typeof t.file === 'string' && typeof t.title === 'string'

/**
 * One artifact's flakes.json: { data } (null when the folder has none), or { problem } when it is not valid JSON, not
 * an object, or its flaky or failed list is not an array of { file, title } strings.
 */
function readFlakes(file, artifact) {
  if (!fs.existsSync(file)) return { data: null, problem: null }
  let parsed
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return { data: null, problem: `the ${artifact} artifact's flakes.json is not valid JSON` }
  }
  if (!parsed || typeof parsed !== 'object')
    return { data: null, problem: `the ${artifact} artifact is not an object` }
  for (const list of ['flaky', 'failed']) {
    if (!Array.isArray(parsed[list]) || !parsed[list].every(isTestEntry))
      return {
        data: null,
        problem: `the ${artifact} artifact's ${list} is not a list of { file, title } strings`,
      }
  }
  return {
    data: { complete: parsed.complete === true, flaky: parsed.flaky, failed: parsed.failed },
    problem: null,
  }
}

/** A run's data from its two artifacts. A run with a malformed artifact is skipped whole, with a warning per problem. */
function runWithData(id, check, quarantine, warn) {
  const problems = [check.problem, quarantine.problem].filter(Boolean)
  if (problems.length === 0) return { id, check: check.data, quarantine: quarantine.data }
  for (const problem of problems) warn(`run ${id} is skipped, its flakes are not read: ${problem}`)
  return { id, check: null, quarantine: null }
}

/** The last `M` runs of a folder of downloaded runs (folders named by run id, newest first). */
export function runsFromDir(dir, M, warn = () => {}) {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^\d+$/.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => Number(b) - Number(a))
    .slice(0, M)
    .map((id) =>
      runWithData(
        id,
        readFlakes(path.join(dir, id, FLAKES_FILE), CHECK_ARTIFACT),
        readFlakes(path.join(dir, id, QUARANTINE_FOLDER, FLAKES_FILE), QUARANTINE_ARTIFACT),
        warn,
      ),
    )
}

/** The last `M` completed runs of ci.yml, with their artifacts downloaded by `gh` into a scratch folder. */
export function runsFromGh(M, repo, gh, onMissing, warn = () => {}) {
  const listed = JSON.parse(
    gh([
      'run',
      'list',
      '--workflow',
      'ci.yml',
      '--status',
      'completed',
      '--limit',
      String(M),
      '--json',
      RUN_FIELDS,
      '--repo',
      repo,
    ]),
  )
  const runs = listed.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)).slice(0, M)
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'flake-ledger-'))
  try {
    return runs.map(({ databaseId }) => {
      const id = String(databaseId)
      const fetch = (artifact, folder) => {
        const dir = path.join(scratch, id, folder)
        fs.mkdirSync(dir, { recursive: true })
        try {
          gh(['run', 'download', id, '--name', artifact, '--dir', dir, '--repo', repo])
        } catch (err) {
          onMissing(
            artifact,
            String(err?.stderr ?? err?.message ?? err)
              .trim()
              .split('\n')[0],
          )
        }
        return readFlakes(path.join(dir, FLAKES_FILE), artifact)
      }
      return runWithData(id, fetch(CHECK_ARTIFACT, '.'), fetch(QUARANTINE_ARTIFACT, QUARANTINE_FOLDER), warn)
    })
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true })
  }
}

/**
 * One row per test seen in the window: in how many runs it was flaky, failed outright, or either. Only
 * runs with a complete artifact count; the runs list counts every run in the window.
 */
export function tally(runs, quarantineList = []) {
  const rows = new Map()
  for (const run of runs) {
    const flakyKeys = new Map()
    const failedKeys = new Map()
    for (const data of [run.check, run.quarantine]) {
      if (!data?.complete) continue
      for (const t of data.flaky) flakyKeys.set(keyOf(t.file, t.title), t)
      for (const t of data.failed) failedKeys.set(keyOf(t.file, t.title), t)
    }
    const keys = new Set([...flakyKeys.keys(), ...failedKeys.keys()])
    for (const key of keys) {
      const t = flakyKeys.get(key) ?? failedKeys.get(key)
      if (!rows.has(key)) rows.set(key, { file: t.file, title: t.title, flaky: 0, failed: 0, seen: 0 })
      const row = rows.get(key)
      if (flakyKeys.has(key)) row.flaky += 1
      if (failedKeys.has(key)) row.failed += 1
      row.seen += 1
    }
  }
  return [...rows.values()]
    .map((row) => ({ ...row, quarantined: quarantineList.some((entry) => grepMatches(entry, row)) }))
    .sort((a, b) => b.flaky - a.flaky || b.failed - a.failed || byFileThenTitle(a, b))
}

/** Tests that flaked in at least `N` runs of the window and are not quarantined yet. Outright failures do not count. */
export function quarantineCandidates(rows, flakesMin) {
  return rows.filter((row) => row.flaky >= flakesMin && !row.quarantined)
}

/** Whether a file is an existing file under e2e/, named as a normalized relative path (no `..`, not absolute). */
function isTestFile(file, repoRoot) {
  return (
    typeof file === 'string' &&
    file.startsWith(`${TEST_DIR}/`) &&
    path.posix.normalize(file) === file &&
    !file.split('/').includes('..') &&
    fs.existsSync(path.join(repoRoot, file))
  )
}

/** The problems with a quarantine list: its shape, every file under e2e/, and no test listed twice. */
export function quarantineProblems(list, repoRoot) {
  if (!Array.isArray(list)) return ['the list is not an array']
  const problems = []
  const seen = new Set()
  list.forEach((entry, i) => {
    const name = `entry ${i}`
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      problems.push(`${name}: not an object`)
      return
    }
    for (const field of QUARANTINE_FIELDS) if (!(field in entry)) problems.push(`${name}: no ${field}`)
    const { file, title, added, flakes, runs, note } = entry
    if (!isTestFile(file, repoRoot)) {
      const gone =
        typeof file === 'string' &&
        file.startsWith(`${TEST_DIR}/`) &&
        !fs.existsSync(path.join(repoRoot, file))
      problems.push(
        gone
          ? `${name}: file ${file} is missing (renamed or deleted?): remove its entry or update the file`
          : `${name}: file ${JSON.stringify(file)} is not a file under ${TEST_DIR}/`,
      )
    }
    if (typeof title !== 'string' || title === '') problems.push(`${name}: title is not a non-empty string`)
    if (typeof added !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(added))
      problems.push(`${name}: added is not YYYY-MM-DD`)
    if (!Number.isInteger(flakes) || flakes < 0) problems.push(`${name}: flakes is not a count`)
    if (!Number.isInteger(runs) || runs < 0) problems.push(`${name}: runs is not a count`)
    if (typeof note !== 'string') problems.push(`${name}: note is not a string`)
    const key = keyOf(file, title)
    if (seen.has(key)) problems.push(`${name}: ${JSON.stringify(title)} in ${file} is listed twice`)
    seen.add(key)
  })
  return problems
}

function readQuarantine(file) {
  if (!fs.existsSync(file)) return []
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function positiveInt(value, flag, fallback) {
  if (value === undefined) return fallback
  if (!/^[1-9]\d*$/.test(value)) throw new Error(`${flag} must be a positive whole number, not ${value}`)
  return Number(value)
}

/** The window's runs: from --from, or from GitHub through `gh`. */
function loadRuns(values, M, io) {
  const warn = (message) => io.err(`::warning::flake-ledger: ${message}`)
  if (values.from) {
    if (!fs.existsSync(values.from)) throw new Error(`no folder at ${values.from}`)
    return runsFromDir(values.from, M, warn)
  }
  const repo =
    values.repo ?? io.gh(['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner']).trim()
  const missing = new Map()
  const runs = runsFromGh(
    M,
    repo,
    io.gh,
    (artifact, reason) => {
      const seen = missing.get(artifact) ?? { count: 0, reason }
      missing.set(artifact, { count: seen.count + 1, reason: seen.reason })
    },
    warn,
  )
  for (const [artifact, { count, reason }] of missing) {
    io.err(`${count} of ${runs.length} runs have no ${artifact} artifact (first reason: ${reason})`)
  }
  return runs
}

const withData = (run) => Boolean(run.check?.complete || run.quarantine?.complete)

function cmdExtract(args, io) {
  const outDir = args.at(-1)
  const resultsPaths = args.slice(0, -1)
  if (resultsPaths.length === 0) return io.usage()
  const result = extract(resultsPaths, outDir)
  if (result.problem) io.err(`::warning::flake-ledger: ${result.problem}`)
  io.out(
    `flake-ledger: ${result.flaky.length} flaky, ${result.failed.length} failed (complete: ${result.complete})`,
  )
  return 0
}

function cmdLedger(values, io, quarantineList) {
  const M = positiveInt(values.runs, '--runs', DEFAULT_RUNS)
  const runs = loadRuns(values, M, io)
  const rows = tally(runs, quarantineList)
  io.out(`window: ${runs.length} runs, ${runs.filter(withData).length} with data`)
  if (rows.length === 0) io.out('no flaky or failed tests in the window')
  for (const row of rows) {
    io.out(
      `${String(row.flaky).padStart(5)} flaky ${String(row.failed).padStart(4)} failed ` +
        `${String(row.seen).padStart(3)} runs  ${row.quarantined ? 'quarantined' : '-          '}  ${row.file}: ${row.title}`,
    )
  }
  return 0
}

/** The current suite's tests, from the listing. Throws, so nothing is checked against a suite it could not read. */
function readCurrentSuite(io) {
  let listing
  try {
    listing = io.listTests()
  } catch (err) {
    throw new Error(
      `cannot list the current suite (${err instanceof Error ? err.message.split('\n')[0] : err}), nothing added or written`,
    )
  }
  if (!Array.isArray(listing?.suites))
    throw new Error('cannot list the current suite (no suites), nothing added or written')
  if (Array.isArray(listing.errors) && listing.errors.length > 0) {
    const first = String(listing.errors[0]?.message ?? 'no message').split('\n')[0]
    throw new Error(
      `cannot list the current suite (${listing.errors.length} error(s), first: ${first}), nothing added or written`,
    )
  }
  return listedTests(listing)
}

function cmdQuarantine(values, io, quarantineList, quarantinePath) {
  const M = positiveInt(values.runs, '--runs', DEFAULT_RUNS)
  const N = positiveInt(values.flakes, '--flakes', DEFAULT_FLAKES)
  const suite = readCurrentSuite(io)
  const runs = loadRuns(values, M, io)
  const candidates = quarantineCandidates(tally(runs, quarantineList), N)
  const gone = candidates.filter((row) => !fs.existsSync(path.join(io.repoRoot, row.file)))
  for (const row of gone) io.out(`not added: ${row.file}: ${row.title} (its file is gone)`)
  const present = candidates.filter((row) => !gone.includes(row))
  const current = []
  for (const row of present) {
    const reason = skipReason(row, suite)
    if (reason) io.out(`not added: ${row.file}: ${row.title} (${reason})`)
    else current.push(row)
  }
  if (current.length === 0) {
    io.out(`no test flaked in ${N} or more of the last ${runs.length} runs that is not quarantined yet`)
    return 0
  }
  const withReport = runs.filter(withData).length
  const added = current.map((row) => ({
    file: row.file,
    title: row.title,
    added: io.now().toISOString().slice(0, 10),
    flakes: row.flaky,
    runs: withReport,
    note: `flaked in ${row.flaky} of the ${withReport} CI runs with a report among the last ${runs.length}`,
  }))
  for (const entry of added)
    io.out(`${values.write ? 'added' : 'would add'}: ${entry.file}: ${entry.title} (${entry.note})`)
  if (!values.write) {
    io.out('dry run: nothing written; pass --write to add these to e2e/quarantine.json')
    return 0
  }
  const next = [...quarantineList, ...added]
  const problems = quarantineProblems(next, io.repoRoot)
  if (problems.length > 0)
    throw new Error(`the quarantine list would be invalid, nothing written:\n  ${problems.join('\n  ')}`)
  fs.writeFileSync(io.quarantinePath, `${JSON.stringify(next, null, 2)}\n`)
  return 0
}

/**
 * Runs the command line. io: gh (a runner of gh's arguments), now, repoRoot, quarantinePath, out and err
 * (line writers). Returns the exit code.
 */
export function main(argv, io = {}) {
  const repoRoot = io.repoRoot ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const env = {
    gh: io.gh ?? realGh,
    now: io.now ?? (() => new Date()),
    repoRoot,
    quarantinePath: io.quarantinePath ?? path.join(repoRoot, TEST_DIR, 'quarantine.json'),
    listTests: io.listTests ?? (() => realListTests(repoRoot)),
    out: io.out ?? ((line) => console.log(line)),
    err: io.err ?? ((line) => console.error(line)),
    usage: () => {
      ;(io.err ?? console.error)(USAGE)
      return 2
    },
  }
  let parsed
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        runs: { type: 'string' },
        flakes: { type: 'string' },
        write: { type: 'boolean' },
        repo: { type: 'string' },
        from: { type: 'string' },
      },
    })
  } catch (err) {
    env.err(err instanceof Error ? err.message : String(err))
    return env.usage()
  }
  const [command, ...rest] = parsed.positionals
  try {
    if (command === 'extract') return cmdExtract(rest, env)
    if (command === 'ledger' || command === 'quarantine') {
      if (rest.length > 0) return env.usage()
      const quarantineList = readQuarantine(env.quarantinePath)
      return command === 'ledger'
        ? cmdLedger(parsed.values, env, quarantineList)
        : cmdQuarantine(parsed.values, env, quarantineList, env.quarantinePath)
    }
    return env.usage()
  } catch (err) {
    env.err(`flake-ledger: ${err instanceof Error ? err.message : String(err)}`)
    return 1
  }
}

/** Whether this file is the script node was started with, by its real path (a symlink to it counts). */
function isEntryPoint() {
  if (!process.argv[1]) return false
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (isEntryPoint()) {
  process.exitCode = main(process.argv.slice(2))
}
