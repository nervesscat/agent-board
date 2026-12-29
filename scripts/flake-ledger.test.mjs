import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterAll, describe, expect, it } from 'vitest'

import { extract, main, quarantineProblems, runsFromDir, tally } from './flake-ledger.mjs'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SCRIPT = path.join(REPO_ROOT, 'scripts', 'flake-ledger.mjs')
const made = []
afterAll(() => made.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })))

const scratch = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `flake-ledger-test-${prefix}-`))
  made.push(dir)
  return dir
}

/** A Playwright JSON report: one file with a flaky test, a nested flaky test, an outright failure, a passing and a skipped test. */
function report() {
  const spec = (title, status) => ({ title, file: 'alpha.spec.ts', tests: [{ projectName: 'e2e', status }] })
  return {
    config: {},
    suites: [
      {
        title: 'alpha.spec.ts',
        file: 'alpha.spec.ts',
        specs: [
          spec('flaky one', 'flaky'),
          spec('expected one', 'expected'),
          spec('skipped one', 'skipped'),
          spec('unexpected one', 'unexpected'),
        ],
        suites: [{ title: 'Settings', file: 'alpha.spec.ts', specs: [spec('nested flaky', 'flaky')] }],
      },
    ],
    errors: [],
    stats: {},
  }
}

describe('extract', () => {
  it('brings the reports of the parts of a split run together, and is incomplete when one part has none', () => {
    const dir = scratch('extract-parts')
    const [one, two, out] = ['one.json', 'two.json', 'out'].map((name) => path.join(dir, name))
    fs.writeFileSync(one, JSON.stringify(report()))
    const spec = { title: 'late one', file: 'beta.spec.ts', tests: [{ projectName: 'e2e', status: 'flaky' }] }
    fs.writeFileSync(two, JSON.stringify({ suites: [{ title: 'beta.spec.ts', specs: [spec] }], errors: [] }))
    expect(main(['extract', one, two, out], { out: () => {}, err: () => {} })).toBe(0)
    const written = () => JSON.parse(fs.readFileSync(path.join(out, 'flakes.json'), 'utf8'))
    expect(written().complete).toBe(true)
    expect(written().flaky.map((t) => t.title)).toEqual(['Settings › nested flaky', 'flaky one', 'late one'])
    expect(written().failed).toHaveLength(1)

    const err = []
    const missing = path.join(dir, 'three.json')
    expect(main(['extract', one, missing, two, out], { out: () => {}, err: (line) => err.push(line) })).toBe(
      0,
    )
    expect(written()).toEqual({ complete: false, flaky: [], failed: [], ran: [] })
    expect(err.join()).toContain(`no test report at ${missing}`)
  })

  it('lists the flaky and the outright failed tests, and leaves out the passed and skipped ones', () => {
    const dir = scratch('extract')
    const results = path.join(dir, 'results.json')
    fs.writeFileSync(results, JSON.stringify(report()))
    const out = path.join(dir, 'out')
    const result = extract(results, out)
    expect(result.problem).toBeNull()
    const written = JSON.parse(fs.readFileSync(path.join(out, 'flakes.json'), 'utf8'))
    expect(written).toEqual({
      complete: true,
      flaky: [
        { file: 'e2e/alpha.spec.ts', title: 'Settings › nested flaky' },
        { file: 'e2e/alpha.spec.ts', title: 'flaky one' },
      ],
      failed: [{ file: 'e2e/alpha.spec.ts', title: 'unexpected one' }],
      ran: [
        { file: 'e2e/alpha.spec.ts', title: 'Settings › nested flaky' },
        { file: 'e2e/alpha.spec.ts', title: 'expected one' },
        { file: 'e2e/alpha.spec.ts', title: 'flaky one' },
        { file: 'e2e/alpha.spec.ts', title: 'unexpected one' },
      ],
    })
  })

  it('lists in ran every test with a result in the run, and leaves out a skipped test', () => {
    const dir = scratch('ran')
    const results = path.join(dir, 'results.json')
    const passing = (title, status) => ({
      title,
      file: 'beta.spec.ts',
      tests: [{ projectName: 'e2e', status }],
    })
    fs.writeFileSync(
      results,
      JSON.stringify({
        suites: [
          {
            title: 'beta.spec.ts',
            file: 'beta.spec.ts',
            specs: [passing('passes', 'expected'), passing('is skipped', 'skipped')],
          },
        ],
      }),
    )
    const out = path.join(dir, 'out')
    expect(extract(results, out).problem).toBeNull()
    const written = JSON.parse(fs.readFileSync(path.join(out, 'flakes.json'), 'utf8'))
    expect(written.ran).toEqual([{ file: 'e2e/beta.spec.ts', title: 'passes' }])
    expect(written.flaky).toEqual([])
    expect(written.failed).toEqual([])
  })

  it('gives complete: false, empty lists and a problem when the report is missing', () => {
    const dir = scratch('missing')
    const out = path.join(dir, 'out')
    const result = extract(path.join(dir, 'nope.json'), out)
    expect(result.problem).toMatch(/no test report/)
    expect(JSON.parse(fs.readFileSync(path.join(out, 'flakes.json'), 'utf8'))).toEqual({
      complete: false,
      flaky: [],
      failed: [],
      ran: [],
    })
  })

  it('gives complete: false when the report is truncated or has no suites', () => {
    const dir = scratch('truncated')
    const truncated = path.join(dir, 'truncated.json')
    fs.writeFileSync(truncated, JSON.stringify(report()).slice(0, 120))
    expect(extract(truncated, path.join(dir, 'a')).complete).toBe(false)
    expect(extract(truncated, path.join(dir, 'a')).problem).toMatch(/cannot be read/)
    const noSuites = path.join(dir, 'nosuites.json')
    fs.writeFileSync(noSuites, '{"stats":{}}')
    expect(extract(noSuites, path.join(dir, 'b')).complete).toBe(false)
  })

  it('gives complete: false when the report parses but records errors (the run failed before any test ran)', () => {
    const dir = scratch('noresults')
    const results = path.join(dir, 'results.json')
    const failed = {
      config: {},
      suites: [{ title: 'gamma.spec.ts', file: 'gamma.spec.ts', specs: [] }],
      errors: [{ message: 'global setup failed' }],
    }
    fs.writeFileSync(results, JSON.stringify(failed))
    const out = path.join(dir, 'out')
    const result = extract(results, out)
    expect(result.complete).toBe(false)
    expect(result.problem).toMatch(/global setup failed/)
    expect(JSON.parse(fs.readFileSync(path.join(out, 'flakes.json'), 'utf8'))).toEqual({
      complete: false,
      flaky: [],
      failed: [],
      ran: [],
    })
  })

  it('gives complete: true with empty lists and no warning when the report has no results and no errors (a run with no tests)', () => {
    const dir = scratch('notests')
    const results = path.join(dir, 'results.json')
    const empty = {
      config: {},
      suites: [{ title: 'gamma.spec.ts', file: 'gamma.spec.ts', specs: [] }],
      errors: [],
    }
    fs.writeFileSync(results, JSON.stringify(empty))
    const out = path.join(dir, 'out')
    const result = extract(results, out)
    expect(result.problem).toBeNull()
    expect(JSON.parse(fs.readFileSync(path.join(out, 'flakes.json'), 'utf8'))).toEqual({
      complete: true,
      flaky: [],
      failed: [],
      ran: [],
    })
  })

  it('exits 0 from the command line when the report is missing, and warns', () => {
    const dir = scratch('cli')
    const err = []
    const code = main(['extract', path.join(dir, 'nope.json'), path.join(dir, 'out')], {
      err: (line) => err.push(line),
      out: () => {},
    })
    expect(code).toBe(0)
    expect(err.join('\n')).toMatch(/::warning::flake-ledger: no test report/)
  })
})

describe('the command line entry', () => {
  it('runs the script through a symlink in a scratch folder, and writes its output', () => {
    const dir = scratch('symlink')
    const link = path.join(dir, 'flake-ledger-link.mjs')
    fs.symlinkSync(SCRIPT, link)
    const out = path.join(dir, 'out')
    const result = spawnSync(process.execPath, [link, 'extract', path.join(dir, 'nope.json'), out], {
      encoding: 'utf8',
    })
    expect(result.status).toBe(0)
    expect(result.stderr).toMatch(/::warning::flake-ledger: no test report/)
    expect(JSON.parse(fs.readFileSync(path.join(out, 'flakes.json'), 'utf8')).complete).toBe(false)
  })
})

/**
 * A folder of 25 downloaded runs (ids 1 to 25; 25 is the newest). In the window of 20 (ids 6 to 25):
 * "alpha flakes three" is flaky in 23, 24, 25; "alpha flakes two" in 24 and 25; "alpha fails" fails
 * outright in five runs and is never flaky. "alpha old flake" is flaky in runs 3, 4 and 5, outside the
 * window. Run 22 has no artifact (no data).
 */
function windowFixture() {
  const dir = scratch('window')
  const test = (file, title) => ({ file, title })
  const alpha = (title) => test('e2e/alpha.spec.ts', title)
  const flakyIn = {
    'alpha flakes three': [23, 24, 25],
    'alpha flakes two': [24, 25],
    'alpha old flake': [3, 4, 5],
  }
  const failedIn = { 'alpha fails': [21, 20, 23, 24, 25] }
  for (let id = 1; id <= 25; id += 1) {
    const folder = path.join(dir, String(id))
    fs.mkdirSync(folder)
    if (id === 22) continue
    const flaky = Object.entries(flakyIn)
      .filter(([, runs]) => runs.includes(id))
      .map(([title]) => alpha(title))
    const failed = Object.entries(failedIn)
      .filter(([, runs]) => runs.includes(id))
      .map(([title]) => alpha(title))
    fs.writeFileSync(path.join(folder, 'flakes.json'), JSON.stringify({ complete: true, flaky, failed }))
  }
  return dir
}

/**
 * A window of 20 runs (ids 1 to 20) of which only 18, 19 and 20 have a report. "sparse flake" is flaky in all three
 * of those; the other 17 runs have no artifact.
 */
function sparseFixture() {
  const dir = scratch('sparse')
  for (let id = 1; id <= 20; id += 1) {
    const folder = path.join(dir, String(id))
    fs.mkdirSync(folder)
    if (id < 18) continue
    const flaky = [{ file: 'e2e/alpha.spec.ts', title: 'sparse flake' }]
    fs.writeFileSync(path.join(folder, 'flakes.json'), JSON.stringify({ complete: true, flaky, failed: [] }))
  }
  return dir
}

/** A repo root for the quarantine file's checks: the spec files the fixture names, and an empty list. */
function fakeRepo(list = []) {
  const root = scratch('repo')
  fs.mkdirSync(path.join(root, 'e2e'))
  fs.writeFileSync(path.join(root, 'e2e', 'alpha.spec.ts'), '')
  fs.writeFileSync(path.join(root, 'e2e', 'quarantine.json'), `${JSON.stringify(list, null, 2)}\n`)
  return root
}

/** A Playwright JSON listing of one file with these tests at its top level (listed, so status skipped). */
function listingOf(titles, file = 'alpha.spec.ts') {
  const spec = (title) => ({ title, file, tests: [{ projectName: 'e2e', status: 'skipped' }] })
  return { config: {}, suites: [{ title: file, file, specs: titles.map(spec) }], errors: [], stats: {} }
}

/** A Playwright JSON listing of one file: `specs` at its top level, and `describes` (describe title → spec titles). */
function treeOf({ specs = [], describes = {} }, file = 'alpha.spec.ts') {
  // A spec is a title, or { title, tags } with the tags as Playwright's JSON lists them (without the '@').
  const spec = (entry) => {
    const { title, tags = [] } = typeof entry === 'string' ? { title: entry } : entry
    return { title, file, tags, tests: [{ projectName: 'e2e', status: 'skipped' }] }
  }
  const suites = Object.entries(describes).map(([title, titles]) => ({
    title,
    file,
    specs: titles.map(spec),
  }))
  return {
    config: {},
    suites: [{ title: file, file, specs: specs.map(spec), suites }],
    errors: [],
    stats: {},
  }
}

/** A folder of three complete runs (ids 1 to 3), each with these flaky tests. */
function threeRunsOf(flaky) {
  const dir = scratch('three')
  for (let id = 1; id <= 3; id += 1) {
    const folder = path.join(dir, String(id))
    fs.mkdirSync(folder)
    fs.writeFileSync(path.join(folder, 'flakes.json'), JSON.stringify({ complete: true, flaky, failed: [] }))
  }
  return dir
}

/** The tests of the fixture suite: every title the windows above and the file checks name, in alpha.spec.ts. */
const CURRENT_TITLES = [
  'alpha flakes three',
  'alpha flakes two',
  'alpha fails',
  'alpha old flake',
  'alpha flake',
  'sparse flake',
]

/** Runs the command with output captured. listTests defaults to the fixture suite: no test here starts Playwright. */
function run(argv, io = {}) {
  const out = []
  const err = []
  const code = main(argv, {
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    now: () => new Date('2026-11-27T12:00:00Z'),
    listTests: () => listingOf(CURRENT_TITLES),
    ...io,
  })
  return { code, out: out.join('\n'), err: err.join('\n') }
}

describe('ledger and quarantine windows', () => {
  it('reads the newest 20 runs only', () => {
    const runs = runsFromDir(windowFixture(), 20)
    expect(runs).toHaveLength(20)
    expect(runs[0].id).toBe('25')
    expect(runs.at(-1).id).toBe('6')
  })

  it('counts flaky runs in the window only, and failed runs apart from flaky ones', () => {
    const rows = tally(runsFromDir(windowFixture(), 20))
    const row = (title) => rows.find((r) => r.title === title)
    expect(row('alpha flakes three')).toMatchObject({ flaky: 3, failed: 0, seen: 3 })
    expect(row('alpha flakes two')).toMatchObject({ flaky: 2, failed: 0 })
    expect(row('alpha fails')).toMatchObject({ flaky: 0, failed: 5 })
    expect(row('alpha old flake')).toBeUndefined()
  })

  it('ledger prints one line per test with its counts, and the window with its runs without data', () => {
    const dir = windowFixture()
    const repo = fakeRepo([
      {
        file: 'e2e/alpha.spec.ts',
        title: 'alpha flakes two',
        added: '2026-11-01',
        flakes: 3,
        runs: 20,
        note: 'x',
      },
    ])
    const { code, out } = run(['ledger', '--from', dir], {
      repoRoot: repo,
      quarantinePath: path.join(repo, 'e2e', 'quarantine.json'),
    })
    expect(code).toBe(0)
    const lines = out.split('\n')
    expect(lines[0]).toBe('window: 20 runs, 19 with data')
    expect(lines.filter((l) => l.includes('e2e/alpha.spec.ts:'))).toHaveLength(3)
    expect(lines.find((l) => l.includes('alpha flakes three'))).toMatch(/3 flaky\s+0 failed\s+3 runs\s+-/)
    expect(lines.find((l) => l.includes('alpha flakes two'))).toMatch(
      /2 flaky\s+0 failed\s+2 runs\s+quarantined/,
    )
    expect(lines.find((l) => l.includes('alpha fails'))).toMatch(/0 flaky\s+5 failed\s+5 runs/)
  })
})

describe('quarantine threshold', () => {
  it('a dry run names only the test that flaked 3 times in the window, and writes nothing', () => {
    const dir = windowFixture()
    const repo = fakeRepo([])
    const quarantinePath = path.join(repo, 'e2e', 'quarantine.json')
    const before = fs.readFileSync(quarantinePath, 'utf8')
    const { code, out } = run(['quarantine', '--from', dir], { repoRoot: repo, quarantinePath })
    expect(code).toBe(0)
    expect(out).toMatch(/would add: e2e\/alpha\.spec\.ts: alpha flakes three/)
    expect(out).not.toMatch(/flakes two|alpha fails|old flake/)
    expect(out).toMatch(/dry run: nothing written/)
    expect(fs.readFileSync(quarantinePath, 'utf8')).toBe(before)
  })

  it('--write adds only that test, with its flake count, the runs with data, and the date', () => {
    const dir = windowFixture()
    const repo = fakeRepo([])
    const quarantinePath = path.join(repo, 'e2e', 'quarantine.json')
    const { code } = run(['quarantine', '--from', dir, '--write'], { repoRoot: repo, quarantinePath })
    expect(code).toBe(0)
    expect(JSON.parse(fs.readFileSync(quarantinePath, 'utf8'))).toEqual([
      {
        file: 'e2e/alpha.spec.ts',
        title: 'alpha flakes three',
        added: '2026-11-27',
        flakes: 3,
        runs: 19,
        note: 'flaked in 3 of the 19 CI runs with a report among the last 20',
      },
    ])
  })

  it('counts the runs with a report in the record and the text, not the whole window', () => {
    const dir = sparseFixture()
    const repo = fakeRepo([])
    const quarantinePath = path.join(repo, 'e2e', 'quarantine.json')
    const dry = run(['quarantine', '--from', dir], { repoRoot: repo, quarantinePath })
    expect(dry.out).toMatch(
      /would add: e2e\/alpha\.spec\.ts: sparse flake \(flaked in 3 of the 3 CI runs with a report among the last 20\)/,
    )
    expect(dry.out).not.toMatch(/of the last 20 CI runs/)
    const { code } = run(['quarantine', '--from', dir, '--write'], { repoRoot: repo, quarantinePath })
    expect(code).toBe(0)
    expect(JSON.parse(fs.readFileSync(quarantinePath, 'utf8'))).toEqual([
      {
        file: 'e2e/alpha.spec.ts',
        title: 'sparse flake',
        added: '2026-11-27',
        flakes: 3,
        runs: 3,
        note: 'flaked in 3 of the 3 CI runs with a report among the last 20',
      },
    ])
  })

  it('adds a candidate whose title is in the current suite, and reads that suite through the listing', () => {
    const dir = windowFixture()
    const repo = fakeRepo([])
    const quarantinePath = path.join(repo, 'e2e', 'quarantine.json')
    const listed = []
    const { code, out } = run(['quarantine', '--from', dir, '--write'], {
      repoRoot: repo,
      quarantinePath,
      listTests: () => {
        listed.push(true)
        return listingOf(['alpha flakes three'])
      },
    })
    expect(code).toBe(0)
    expect(listed).toHaveLength(1)
    expect(out).toMatch(/added: e2e\/alpha\.spec\.ts: alpha flakes three/)
    expect(JSON.parse(fs.readFileSync(quarantinePath, 'utf8')).map((e) => e.title)).toEqual([
      'alpha flakes three',
    ])
  })

  it('skips a renamed candidate (its file is there, its title is not in the suite) with a line, in the dry run and in --write', () => {
    const dir = windowFixture()
    const repo = fakeRepo([])
    const quarantinePath = path.join(repo, 'e2e', 'quarantine.json')
    const renamed = { listTests: () => listingOf(['alpha flakes two', 'alpha fails']) }
    const dry = run(['quarantine', '--from', dir], { repoRoot: repo, quarantinePath, ...renamed })
    expect(dry.code).toBe(0)
    expect(dry.out).toMatch(
      /not added: e2e\/alpha\.spec\.ts: alpha flakes three \(not in the current suite\)/,
    )
    expect(dry.out).not.toMatch(/would add/)
    expect(dry.out).toMatch(/no test flaked in 3 or more/)
    const { code, out } = run(['quarantine', '--from', dir, '--write'], {
      repoRoot: repo,
      quarantinePath,
      ...renamed,
    })
    expect(code).toBe(0)
    expect(out).toMatch(/not added: e2e\/alpha\.spec\.ts: alpha flakes three \(not in the current suite\)/)
    expect(fs.readFileSync(quarantinePath, 'utf8')).toBe('[]\n')
  })

  it('a failing listing exits 1 and writes nothing, and a listing with errors does the same', () => {
    const dir = windowFixture()
    const repo = fakeRepo([])
    const quarantinePath = path.join(repo, 'e2e', 'quarantine.json')
    const failing = run(['quarantine', '--from', dir, '--write'], {
      repoRoot: repo,
      quarantinePath,
      listTests: () => {
        throw new Error('Command failed: node cli.js test --list\nboom')
      },
    })
    expect(failing.code).toBe(1)
    expect(failing.err).toMatch(/cannot list the current suite .*nothing added or written/)
    expect(fs.readFileSync(quarantinePath, 'utf8')).toBe('[]\n')

    const erroring = run(['quarantine', '--from', dir, '--write'], {
      repoRoot: repo,
      quarantinePath,
      listTests: () => ({ suites: [], errors: [{ message: 'config is broken' }] }),
    })
    expect(erroring.code).toBe(1)
    expect(erroring.err).toMatch(/config is broken/)
    expect(fs.readFileSync(quarantinePath, 'utf8')).toBe('[]\n')
  })

  it('marks a tagged title as quarantined by an entry its grep text matches, and --write adds nothing for it', () => {
    const dir = threeRunsOf([{ file: 'e2e/alpha.spec.ts', title: 'Outer @tag › X' }])
    const existing = [
      { file: 'e2e/alpha.spec.ts', title: 'Outer › X', added: '2026-11-01', flakes: 3, runs: 20, note: 'x' },
    ]
    const repo = fakeRepo(existing)
    const quarantinePath = path.join(repo, 'e2e', 'quarantine.json')
    const before = fs.readFileSync(quarantinePath, 'utf8')
    const listTests = () => treeOf({ describes: { 'Outer @tag': ['X'] } })
    const ledger = run(['ledger', '--from', dir], { repoRoot: repo, quarantinePath })
    expect(ledger.out.split('\n').find((l) => l.includes('Outer @tag'))).toMatch(/quarantined/)
    const { code, out } = run(['quarantine', '--from', dir, '--write'], {
      repoRoot: repo,
      quarantinePath,
      listTests,
    })
    expect(code).toBe(0)
    expect(out).toMatch(/no test flaked in 3 or more/)
    expect(fs.readFileSync(quarantinePath, 'utf8')).toBe(before)
  })

  it('refuses a candidate whose grep text an already quarantined tagged sibling also matches', () => {
    const dir = threeRunsOf([{ file: 'e2e/alpha.spec.ts', title: 'Outer › X' }])
    const existing = [
      {
        file: 'e2e/alpha.spec.ts',
        title: 'Outer @tag › X',
        added: '2026-11-01',
        flakes: 3,
        runs: 20,
        note: 'x',
      },
    ]
    const repo = fakeRepo(existing)
    const quarantinePath = path.join(repo, 'e2e', 'quarantine.json')
    const before = fs.readFileSync(quarantinePath, 'utf8')
    const listTests = () => treeOf({ describes: { Outer: ['X'], 'Outer @tag': ['X'] } })
    const dry = run(['quarantine', '--from', dir], { repoRoot: repo, quarantinePath, listTests })
    expect(dry.out).toMatch(
      /not added: e2e\/alpha\.spec\.ts: Outer › X \(ambiguous with another test in the file\)/,
    )
    expect(dry.out).not.toMatch(/would add/)
    const { code } = run(['quarantine', '--from', dir, '--write'], {
      repoRoot: repo,
      quarantinePath,
      listTests,
    })
    expect(code).toBe(0)
    expect(fs.readFileSync(quarantinePath, 'utf8')).toBe(before)
  })

  it('refuses a candidate whose title is the grep text of a sibling with a tag option, and writes nothing', () => {
    const dir = threeRunsOf([{ file: 'e2e/alpha.spec.ts', title: 'Y @tt' }])
    const repo = fakeRepo([])
    const quarantinePath = path.join(repo, 'e2e', 'quarantine.json')
    const before = fs.readFileSync(quarantinePath, 'utf8')
    const listTests = () => treeOf({ specs: [{ title: 'Y', tags: ['tt'] }, 'Y @tt'] })
    const dry = run(['quarantine', '--from', dir], { repoRoot: repo, quarantinePath, listTests })
    expect(dry.out).toMatch(
      /not added: e2e\/alpha\.spec\.ts: Y @tt \(ambiguous with another test in the file\)/,
    )
    expect(dry.out).not.toMatch(/would add/)
    const { code } = run(['quarantine', '--from', dir, '--write'], {
      repoRoot: repo,
      quarantinePath,
      listTests,
    })
    expect(code).toBe(0)
    expect(fs.readFileSync(quarantinePath, 'utf8')).toBe(before)
  })

  it('names a test in an untitled describe by its own title, so the entry matches its grep text', () => {
    const dir = threeRunsOf([{ file: 'e2e/alpha.spec.ts', title: 'X' }])
    const repo = fakeRepo([])
    const quarantinePath = path.join(repo, 'e2e', 'quarantine.json')
    const listTests = () => treeOf({ describes: { '': ['X'] } })
    const dry = run(['quarantine', '--from', dir], { repoRoot: repo, quarantinePath, listTests })
    expect(dry.out).toMatch(/would add: e2e\/alpha\.spec\.ts: X /)
    expect(dry.out).not.toMatch(/ › X/)
  })

  it('does not mark a test whose title carries another file name and the entry title as quarantined', () => {
    const dir = threeRunsOf([{ file: 'e2e/b.spec.ts', title: 'a.spec.ts X' }])
    const existing = [
      { file: 'e2e/a.spec.ts', title: 'X', added: '2026-11-01', flakes: 3, runs: 20, note: 'x' },
    ]
    const repo = fakeRepo(existing)
    const quarantinePath = path.join(repo, 'e2e', 'quarantine.json')
    const ledger = run(['ledger', '--from', dir], { repoRoot: repo, quarantinePath })
    expect(ledger.out.split('\n').find((l) => l.endsWith('a.spec.ts X'))).not.toMatch(/quarantined/)
  })

  it('does not add a test that is already quarantined', () => {
    const dir = windowFixture()
    const existing = [
      {
        file: 'e2e/alpha.spec.ts',
        title: 'alpha flakes three',
        added: '2026-11-01',
        flakes: 3,
        runs: 20,
        note: 'x',
      },
    ]
    const repo = fakeRepo(existing)
    const quarantinePath = path.join(repo, 'e2e', 'quarantine.json')
    const { out } = run(['quarantine', '--from', dir, '--write'], { repoRoot: repo, quarantinePath })
    expect(out).toMatch(/no test flaked in 3 or more/)
    expect(JSON.parse(fs.readFileSync(quarantinePath, 'utf8'))).toEqual(existing)
  })

  it('skips a candidate whose file is gone and writes the others, with exit 0; the dry run says the same', () => {
    const dir = scratch('gone')
    const flakes = [
      { file: 'e2e/gone.spec.ts', title: 'gone flake' },
      { file: 'e2e/alpha.spec.ts', title: 'alpha flake' },
    ]
    for (let id = 1; id <= 3; id += 1) {
      const folder = path.join(dir, String(id))
      fs.mkdirSync(folder)
      fs.writeFileSync(
        path.join(folder, 'flakes.json'),
        JSON.stringify({ complete: true, flaky: flakes, failed: [] }),
      )
    }
    const repo = fakeRepo([])
    const quarantinePath = path.join(repo, 'e2e', 'quarantine.json')
    const dry = run(['quarantine', '--from', dir], { repoRoot: repo, quarantinePath })
    expect(dry.code).toBe(0)
    expect(dry.out).toMatch(/not added: e2e\/gone\.spec\.ts: gone flake \(its file is gone\)/)
    expect(dry.out).toMatch(/would add: e2e\/alpha\.spec\.ts: alpha flake/)
    expect(dry.out).not.toMatch(/would add: e2e\/gone/)
    expect(fs.readFileSync(quarantinePath, 'utf8')).toBe('[]\n')

    const { code, out } = run(['quarantine', '--from', dir, '--write'], { repoRoot: repo, quarantinePath })
    expect(code).toBe(0)
    expect(out).toMatch(/not added: e2e\/gone\.spec\.ts/)
    expect(JSON.parse(fs.readFileSync(quarantinePath, 'utf8')).map((e) => e.title)).toEqual(['alpha flake'])
  })

  it('skips a candidate whose title contains the separator, with a line, in the dry run and in --write', () => {
    const dir = scratch('separator')
    const flakes = [{ file: 'e2e/alpha.spec.ts', title: 'Settings › nested flake' }]
    for (let id = 1; id <= 3; id += 1) {
      const folder = path.join(dir, String(id))
      fs.mkdirSync(folder)
      fs.writeFileSync(
        path.join(folder, 'flakes.json'),
        JSON.stringify({ complete: true, flaky: flakes, failed: [] }),
      )
    }
    const repo = fakeRepo([])
    const quarantinePath = path.join(repo, 'e2e', 'quarantine.json')
    const listTests = () => listingOf(['Settings › nested flake'])
    const dry = run(['quarantine', '--from', dir], { repoRoot: repo, quarantinePath, listTests })
    expect(dry.code).toBe(0)
    expect(dry.out).toMatch(
      /not added: e2e\/alpha\.spec\.ts: Settings › nested flake \(a title segment contains ' › ' and cannot be quarantined: rename the test\)/,
    )
    expect(dry.out).not.toMatch(/would add/)
    const { code, out } = run(['quarantine', '--from', dir, '--write'], {
      repoRoot: repo,
      quarantinePath,
      listTests,
    })
    expect(code).toBe(0)
    expect(out).toMatch(/cannot be quarantined: rename the test/)
    expect(fs.readFileSync(quarantinePath, 'utf8')).toBe('[]\n')
  })

  it('writes a test nested in a describe under its own title, joined with the describe by the separator', () => {
    const dir = threeRunsOf([{ file: 'e2e/alpha.spec.ts', title: 'Outer › X' }])
    const repo = fakeRepo([])
    const quarantinePath = path.join(repo, 'e2e', 'quarantine.json')
    const listTests = () => treeOf({ describes: { Outer: ['X'] } })
    const { code, out } = run(['quarantine', '--from', dir, '--write'], {
      repoRoot: repo,
      quarantinePath,
      listTests,
    })
    expect(code).toBe(0)
    expect(out).toMatch(/added: e2e\/alpha\.spec\.ts: Outer › X/)
    expect(JSON.parse(fs.readFileSync(quarantinePath, 'utf8')).map((e) => e.title)).toEqual(['Outer › X'])
  })

  it('skips a test whose grep text another test in its file has, with a line, and writes nothing', () => {
    const dir = threeRunsOf([
      { file: 'e2e/alpha.spec.ts', title: 'Outer › X' },
      { file: 'e2e/alpha.spec.ts', title: 'Outer X' },
    ])
    const repo = fakeRepo([])
    const quarantinePath = path.join(repo, 'e2e', 'quarantine.json')
    const listTests = () => treeOf({ specs: ['Outer X'], describes: { Outer: ['X'] } })
    const dry = run(['quarantine', '--from', dir], { repoRoot: repo, quarantinePath, listTests })
    expect(dry.code).toBe(0)
    expect(dry.out).toMatch(
      /not added: e2e\/alpha\.spec\.ts: Outer › X \(ambiguous with another test in the file\)/,
    )
    expect(dry.out).toMatch(
      /not added: e2e\/alpha\.spec\.ts: Outer X \(ambiguous with another test in the file\)/,
    )
    expect(dry.out).not.toMatch(/would add/)
    const { code } = run(['quarantine', '--from', dir, '--write'], {
      repoRoot: repo,
      quarantinePath,
      listTests,
    })
    expect(code).toBe(0)
    expect(fs.readFileSync(quarantinePath, 'utf8')).toBe('[]\n')
  })

  it('skips a candidate whose grep text a test with a tag between its segments also matches, and writes nothing', () => {
    const dir = threeRunsOf([{ file: 'e2e/alpha.spec.ts', title: 'Outer › X' }])
    const repo = fakeRepo([])
    const quarantinePath = path.join(repo, 'e2e', 'quarantine.json')
    const listTests = () => treeOf({ describes: { Outer: ['X'], 'Outer @slow': ['X'] } })
    const dry = run(['quarantine', '--from', dir], { repoRoot: repo, quarantinePath, listTests })
    expect(dry.code).toBe(0)
    expect(dry.out).toMatch(
      /not added: e2e\/alpha\.spec\.ts: Outer › X \(ambiguous with another test in the file\)/,
    )
    expect(dry.out).not.toMatch(/would add/)
    const { code } = run(['quarantine', '--from', dir, '--write'], {
      repoRoot: repo,
      quarantinePath,
      listTests,
    })
    expect(code).toBe(0)
    expect(fs.readFileSync(quarantinePath, 'utf8')).toBe('[]\n')
  })

  it('skips a candidate whose grep text a tagged test of its file also matches, and writes nothing', () => {
    const dir = threeRunsOf([{ file: 'e2e/alpha.spec.ts', title: 'Plain' }])
    const repo = fakeRepo([])
    const quarantinePath = path.join(repo, 'e2e', 'quarantine.json')
    const listTests = () => treeOf({ specs: ['Plain', 'Plain @slow'] })
    const dry = run(['quarantine', '--from', dir], { repoRoot: repo, quarantinePath, listTests })
    expect(dry.code).toBe(0)
    expect(dry.out).toMatch(
      /not added: e2e\/alpha\.spec\.ts: Plain \(ambiguous with another test in the file\)/,
    )
    expect(dry.out).not.toMatch(/would add/)
    const { code } = run(['quarantine', '--from', dir, '--write'], {
      repoRoot: repo,
      quarantinePath,
      listTests,
    })
    expect(code).toBe(0)
    expect(fs.readFileSync(quarantinePath, 'utf8')).toBe('[]\n')
  })

  it('still writes a candidate whose title a tagged test does not share the prefix of', () => {
    const dir = threeRunsOf([{ file: 'e2e/alpha.spec.ts', title: 'Plain' }])
    const repo = fakeRepo([])
    const quarantinePath = path.join(repo, 'e2e', 'quarantine.json')
    const listTests = () => treeOf({ specs: ['Plain', 'Plainer @slow'] })
    const { code, out } = run(['quarantine', '--from', dir, '--write'], {
      repoRoot: repo,
      quarantinePath,
      listTests,
    })
    expect(code).toBe(0)
    expect(out).toMatch(/added: e2e\/alpha\.spec\.ts: Plain/)
    expect(JSON.parse(fs.readFileSync(quarantinePath, 'utf8')).map((e) => e.title)).toEqual(['Plain'])
  })

  it('skips a candidate with a describe title that contains the separator, with a line', () => {
    const dir = threeRunsOf([{ file: 'e2e/alpha.spec.ts', title: 'A › B › X' }])
    const repo = fakeRepo([])
    const quarantinePath = path.join(repo, 'e2e', 'quarantine.json')
    const listTests = () => treeOf({ describes: { 'A › B': ['X'] } })
    const { code, out } = run(['quarantine', '--from', dir, '--write'], {
      repoRoot: repo,
      quarantinePath,
      listTests,
    })
    expect(code).toBe(0)
    expect(out).toMatch(/not added: e2e\/alpha\.spec\.ts: A › B › X \(a title segment contains ' › '/)
    expect(fs.readFileSync(quarantinePath, 'utf8')).toBe('[]\n')
  })

  it('skips a run whose flakes.json cannot be parsed, with a warning, and counts the good run', () => {
    const dir = scratch('corrupt')
    fs.mkdirSync(path.join(dir, '1'))
    fs.writeFileSync(
      path.join(dir, '1', 'flakes.json'),
      JSON.stringify({
        complete: true,
        flaky: [{ file: 'e2e/alpha.spec.ts', title: 'alpha flake' }],
        failed: [],
      }),
    )
    fs.mkdirSync(path.join(dir, '2'))
    fs.writeFileSync(path.join(dir, '2', 'flakes.json'), '{"complete": tru')
    const repo = fakeRepo([])
    const quarantinePath = path.join(repo, 'e2e', 'quarantine.json')
    const { code, out, err } = run(['ledger', '--from', dir], { repoRoot: repo, quarantinePath })
    expect(code).toBe(0)
    expect(err).toMatch(
      /::warning::flake-ledger: run 2 is skipped, its flakes are not read: .*not valid JSON/,
    )
    expect(out).toMatch(/window: 2 runs, 1 with data/)
    expect(out).toMatch(/1 flaky\s+0 failed\s+1 runs\s+-.*alpha flake/)
  })

  it('an entry with the separator marks the test with a space in its place as quarantined, and --write adds nothing for it', () => {
    const dir = threeRunsOf([{ file: 'e2e/alpha.spec.ts', title: 'Outer X' }])
    const existing = [
      { file: 'e2e/alpha.spec.ts', title: 'Outer › X', added: '2026-11-01', flakes: 3, runs: 20, note: 'x' },
    ]
    const repo = fakeRepo(existing)
    const quarantinePath = path.join(repo, 'e2e', 'quarantine.json')
    const before = fs.readFileSync(quarantinePath, 'utf8')
    const listTests = () => treeOf({ specs: ['Outer X'] })
    const ledger = run(['ledger', '--from', dir], { repoRoot: repo, quarantinePath })
    expect(ledger.out.split('\n').find((l) => l.endsWith('Outer X'))).toMatch(/quarantined/)
    const { code, out } = run(['quarantine', '--from', dir, '--write'], {
      repoRoot: repo,
      quarantinePath,
      listTests,
    })
    expect(code).toBe(0)
    expect(out).not.toMatch(/added|would add/)
    expect(fs.readFileSync(quarantinePath, 'utf8')).toBe(before)
  })

  it('skips a run whose artifact is malformed with a warning, and counts the good run', () => {
    const dir = scratch('malformed')
    const good = { complete: true, flaky: [{ file: 'e2e/alpha.spec.ts', title: 'alpha flake' }], failed: [] }
    const malformed = { complete: true, flaky: 'alpha flake', failed: [{ file: 'e2e/alpha.spec.ts' }] }
    for (const [id, data] of [
      [1, good],
      [2, good],
      [3, good],
      [4, malformed],
    ]) {
      const folder = path.join(dir, String(id))
      fs.mkdirSync(folder)
      fs.writeFileSync(path.join(folder, 'flakes.json'), JSON.stringify(data))
    }
    const repo = fakeRepo([])
    const quarantinePath = path.join(repo, 'e2e', 'quarantine.json')
    const { code, out, err } = run(['quarantine', '--from', dir], { repoRoot: repo, quarantinePath })
    expect(code).toBe(0)
    expect(err).toMatch(/::warning::flake-ledger: run 4 is skipped, its flakes are not read: .*flaky/)
    expect(out).toMatch(
      /would add: e2e\/alpha\.spec\.ts: alpha flake \(flaked in 3 of the 3 CI runs with a report among the last 4\)/,
    )
    const ledger = run(['ledger', '--from', dir], { repoRoot: repo, quarantinePath })
    expect(ledger.code).toBe(0)
    expect(ledger.out).toMatch(/window: 4 runs, 3 with data/)
  })

  it('refuses to write a list that would be invalid, and leaves the file as it was', () => {
    const dir = windowFixture()
    const stale = {
      file: 'e2e/gone.spec.ts',
      title: 'an old entry',
      added: '2026-11-01',
      flakes: 3,
      runs: 20,
      note: 'x',
    }
    const repo = fakeRepo([stale])
    const quarantinePath = path.join(repo, 'e2e', 'quarantine.json')
    const before = fs.readFileSync(quarantinePath, 'utf8')
    const { code, err } = run(['quarantine', '--from', dir, '--write'], { repoRoot: repo, quarantinePath })
    expect(code).toBe(1)
    expect(err).toMatch(/nothing written/)
    expect(fs.readFileSync(quarantinePath, 'utf8')).toBe(before)
  })
})

describe('quarantine file', () => {
  const entry = (over = {}) => ({
    file: 'e2e/alpha.spec.ts',
    title: 'alpha flakes three',
    added: '2026-11-27',
    flakes: 3,
    runs: 20,
    note: 'flaked in 3 of the last 20 CI runs',
    ...over,
  })

  it('the checked-in list is valid, and the empty list is valid', () => {
    const list = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'e2e', 'quarantine.json'), 'utf8'))
    expect(quarantineProblems(list, REPO_ROOT)).toEqual([])
    expect(quarantineProblems([], REPO_ROOT)).toEqual([])
  })

  it('flags a duplicate, a file that is not there, and a missing field', () => {
    const repo = fakeRepo([])
    expect(quarantineProblems([entry(), entry()], repo).join('\n')).toMatch(/listed twice/)
    expect(quarantineProblems([entry({ file: 'e2e/gone.spec.ts' })], repo).join('\n')).toMatch(
      /file e2e\/gone\.spec\.ts is missing \(renamed or deleted\?\): remove its entry/,
    )
    expect(quarantineProblems([entry({ file: 'gone.spec.ts' })], repo).join('\n')).toMatch(
      /not a file under e2e\//,
    )
    const noNote = entry()
    delete noNote.note
    expect(quarantineProblems([noNote], repo).join('\n')).toMatch(/no note/)
    expect(quarantineProblems([entry()], repo)).toEqual([])
  })

  it('flags a file outside e2e/: a ".." segment, even when it exists, or an absolute path', () => {
    const repo = fakeRepo([])
    fs.writeFileSync(path.join(repo, 'package.json'), '{}')
    expect(quarantineProblems([entry({ file: 'e2e/../package.json' })], repo).join('\n')).toMatch(
      /not a file under e2e\//,
    )
    expect(
      quarantineProblems([entry({ file: path.join(repo, 'e2e', 'alpha.spec.ts') })], repo).join('\n'),
    ).toMatch(/not a file under e2e\//)
    expect(quarantineProblems([entry()], repo)).toEqual([])
  })
})

describe('the gh calls', () => {
  it('ledger and quarantine call gh only as repo view, run list and run download, and each run folder gets both artifacts', () => {
    const calls = []
    const gh = (args) => {
      calls.push(args)
      if (args[0] === 'repo') return 'owner/name\n'
      if (args[0] === 'run' && args[1] === 'list') {
        return JSON.stringify(
          Array.from({ length: 21 }, (_, i) => ({
            databaseId: 100 + i,
            headBranch: 'b',
            headSha: 's',
            conclusion: 'success',
            createdAt: new Date(Date.UTC(2026, 10, 1) + i * 60000).toISOString(),
          })),
        )
      }
      if (args[0] === 'run' && args[1] === 'download') {
        const artifact = args[args.indexOf('--name') + 1]
        const dir = args[args.indexOf('--dir') + 1]
        if (artifact === 'e2e-quarantine-flakes') {
          const error = new Error('gh failed')
          error.stderr = 'no valid artifacts found to download'
          throw error
        }
        fs.mkdirSync(dir, { recursive: true })
        fs.writeFileSync(
          path.join(dir, 'flakes.json'),
          JSON.stringify({ complete: true, flaky: [], failed: [] }),
        )
        return ''
      }
      throw new Error(`unexpected gh call: ${args.join(' ')}`)
    }
    const repo = fakeRepo([])
    const { code, err } = run(['quarantine'], {
      gh,
      repoRoot: repo,
      quarantinePath: path.join(repo, 'e2e', 'quarantine.json'),
    })
    expect(code).toBe(0)
    expect(err).toMatch(/20 of 20 runs have no e2e-quarantine-flakes artifact/)

    const allowed = [
      ['repo', 'view'],
      ['run', 'list'],
      ['run', 'download'],
    ]
    for (const args of calls) {
      expect(allowed.some(([a, b]) => args[0] === a && args[1] === b)).toBe(true)
      // Nothing that writes: no re-run, cancel, dispatch or API call, and no HTTP method flag.
      for (const word of ['rerun', 'cancel', 'api', 'dispatch']) expect(args).not.toContain(word)
      expect(args.some((a) => /^--method/i.test(a))).toBe(false)
    }
    expect(calls[1]).toEqual([
      'run',
      'list',
      '--workflow',
      'ci.yml',
      '--status',
      'completed',
      '--limit',
      '20',
      '--json',
      'databaseId,headBranch,headSha,conclusion,createdAt',
      '--repo',
      'owner/name',
    ])
    const downloads = calls.filter((c) => c[1] === 'download')
    expect(downloads).toHaveLength(40)
    expect(downloads.filter((c) => c[c.indexOf('--name') + 1] === 'e2e-flakes')).toHaveLength(20)
  })

  it('an unknown command, or a bad --runs, is a usage error', () => {
    expect(run(['bogus']).code).toBe(2)
    expect(run(['ledger', '--runs', '0', '--from', windowFixture()]).code).toBe(1)
  })
})
