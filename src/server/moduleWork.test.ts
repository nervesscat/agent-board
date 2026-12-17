import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { LAYOUT_ELEMENTS } from '#/lib/layout'
import type { AlertType } from './alerts/registry'

// The db module opens SQLite at import; point it at a throwaway directory before anything loads it.
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-module-work-')))
process.env.DATA_DIR = path.join(tmp, 'data')
process.env.BOARD_ENV = 'test'
process.env.HOME = process.env.USERPROFILE = tmp
process.env.CLAUDE_HOME = path.join(tmp, 'claude-home')
process.env.CLAUDE_BIN = process.execPath
process.env.CLAUDE_ARGS = JSON.stringify([
  fileURLToPath(new URL('../../e2e/fake-claude.mjs', import.meta.url)),
])

const bin = path.join(tmp, 'bin')
fs.mkdirSync(bin, { recursive: true })
const gh = path.join(bin, 'gh')
fs.writeFileSync(
  gh,
  `#!/usr/bin/env node
const fs = require('node:fs')
const log = process.env.FAKE_GH_LOG
if (log) fs.appendFileSync(log, 'gh ' + process.argv.slice(2).join(' ') + '\\n')
const args = process.argv.slice(2)
if (args[0] === 'api' && args[1] === 'user') {
  process.stdout.write(JSON.stringify({ login: 'tester' }))
  process.exit(0)
}
if (args[0] === 'pr' && args[1] === 'list') {
  process.stdout.write(fs.readFileSync(process.env.FAKE_GH_PRS, 'utf8'))
  process.exit(0)
}
if (args[0] === 'pr' && args[1] === 'view') {
  process.stdout.write(JSON.stringify({ state: 'OPEN', mergedAt: null }))
  process.exit(0)
}
process.stdout.write('{}')
`,
)
fs.chmodSync(gh, 0o755)
const savedPath = process.env.PATH
process.env.PATH = `${bin}${path.delimiter}${savedPath ?? ''}`

let db: typeof import('#/db').db
let schema: typeof import('#/db').schema
let projects: typeof import('./projects')
let moduleWork: typeof import('./moduleWork')
let registry: typeof import('./alerts/registry')
let evaluate: typeof import('./alerts/evaluate')
let reports: typeof import('./reports')
let prs: typeof import('./prs')

beforeAll(async () => {
  ;({ db, schema } = await import('#/db'))
  projects = await import('./projects')
  moduleWork = await import('./moduleWork')
  registry = await import('./alerts/registry')
  evaluate = await import('./alerts/evaluate')
  reports = await import('./reports')
  prs = await import('./prs')
}, 120_000)

afterEach(() => {
  delete process.env.FAKE_GH_LOG
  delete process.env.FAKE_GH_PRS
})
afterAll(() => {
  process.env.PATH = savedPath
})

let count = 0
const newProject = (label: string) => projects.createProject({ name: `${label} ${++count}` }, 'human').id
const hide = (projectId: number, ...pages: string[]) =>
  projects.updateProject(
    projectId,
    { layout: pages.length ? pages.map((id) => ({ id, area: 'nav', hidden: true })) : null },
    'human',
  )

const navElements = LAYOUT_ELEMENTS.filter((e) => e.area === 'nav')
const isLocked = (e: (typeof LAYOUT_ELEMENTS)[number]) => 'locked' in e && Boolean(e.locked)
const hideableNav = navElements.filter((e) => !isLocked(e)).map((e) => e.id)
const lockedNav = navElements.filter(isLocked).map((e) => e.id)
const navIds = navElements.map((e) => e.id)

describe('MODULE_WORK', () => {
  it('has exactly one entry per hideable nav element, no keys for locked pages or other areas', () => {
    expect(lockedNav.sort()).toEqual(['nav.features', 'nav.overview'])
    expect(Object.keys(moduleWork.MODULE_WORK).sort()).toEqual([...hideableNav].sort())
    for (const id of Object.keys(moduleWork.MODULE_WORK)) {
      expect(navIds, id).toContain(id)
      expect(lockedNav, id).not.toContain(id)
    }
    expect(Object.keys(moduleWork.MODULE_WORK).every((id) => id.startsWith('nav.'))).toBe(true)
  })

  it('declares, for every page, the alert types the registry assigns to that module', () => {
    const types = registry.allAlertTypes()
    for (const [module, work] of Object.entries(moduleWork.MODULE_WORK)) {
      const expected = types
        .filter((t) => t.module === module)
        .map((t) => t.type)
        .sort()
      expect([...work.checks].sort(), module).toEqual(expected)
      for (const id of work.checks) {
        expect(
          types.find((t) => t.type === id),
          id,
        ).toMatchObject({ module })
      }
    }
  })
})

describe('the alert registry declares its module', () => {
  it('gives every type a module: null for board-wide alerts, and only cross-page project alerts', () => {
    const types = registry.allAlertTypes()
    expect(types.length).toBeGreaterThan(0)
    for (const type of types) {
      expect(Object.hasOwn(type, 'module'), type.type).toBe(true)
      if (type.scope === 'board') expect(type.module, type.type).toBeNull()
      if (type.module !== null) expect(navIds, type.type).toContain(type.module)
    }
    const projectNulls = types
      .filter((t) => t.scope === 'project' && t.module === null)
      .map((t) => t.type)
      .sort()
    // A project alert that belongs to no single page: the release stage's tickets, and the mixed
    // jobs-and-previews leftover check (it leaves previews out itself while Previews is hidden).
    expect(projectNulls).toEqual(['leftover-process', 'release-due'])
  })
})

describe('a hidden page runs none of its declared checks', () => {
  it('walks every page: its alert types do not run while it is hidden, and run when it is shown', async () => {
    const projectId = newProject('check walk')
    const previous = new Map<string, AlertType['check']>()
    const calls = new Map<string, number>()
    try {
      // Instrument each declared real check: the evaluator is what is under test, and the real type
      // keeps its identity, module and registry.
      for (const work of Object.values(moduleWork.MODULE_WORK))
        for (const id of work.checks) {
          const type = registry.findAlertType(id)!
          if (previous.has(id)) continue
          previous.set(id, type.check)
          type.check = () => {
            calls.set(id, (calls.get(id) ?? 0) + 1)
            return []
          }
        }

      for (const [module, work] of Object.entries(moduleWork.MODULE_WORK)) {
        for (const id of work.checks) {
          calls.set(id, 0)
          hide(projectId, module)
          await evaluate.evaluateAlerts({ projectId, type: id })
          expect(calls.get(id), `${id} while ${module} is hidden`).toBe(0)
          calls.set(id, 0)
          hide(projectId)
          await evaluate.evaluateAlerts({ projectId, type: id })
          expect(calls.get(id), `${id} while ${module} is shown`).toBe(1)
        }
      }
    } finally {
      for (const [id, check] of previous) registry.findAlertType(id)!.check = check
    }
  })
})

const PR_FIXTURE = [
  {
    number: 7,
    title: 'pr seven',
    url: 'https://github.com/acme/app/pull/7',
    author: { login: 'ana' },
    headRefName: 'feat/7',
    baseRefName: 'main',
    headRefOid: 'abc1234',
    isDraft: false,
    reviewDecision: '',
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    statusCheckRollup: [],
    updatedAt: '2026-10-01T10:00:00Z',
    mergedAt: null,
    reviews: [],
    reviewRequests: [],
    comments: [],
    requested: false,
    assigned: false,
    involvesMe: true,
  },
]

let ghRuns = 0
function fakeGh() {
  const log = path.join(tmp, `gh-${++ghRuns}.log`)
  const prsFile = path.join(tmp, `gh-prs-${ghRuns}.json`)
  fs.writeFileSync(prsFile, JSON.stringify(PR_FIXTURE))
  process.env.FAKE_GH_LOG = log
  process.env.FAKE_GH_PRS = prsFile
  return {
    log,
    calls: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).length : 0),
  }
}

describe('a hidden page runs none of its declared jobs', () => {
  it('does not refresh the PR queue hidden, and refreshes it once shown', async () => {
    prs.resetPrRefreshes()
    const gh = fakeGh()
    const projectId = newProject('pr job')
    const repoPath = path.join(tmp, `repo-${++count}`)
    fs.mkdirSync(repoPath, { recursive: true })
    const repoId = db
      .insert(schema.repos)
      .values({ projectId, name: 'app', repoPath, baseBranch: 'main', githubRepo: 'acme/app' })
      .returning()
      .get().id
    const work = moduleWork.MODULE_WORK['nav.prs']
    const job = work.jobs.find((j) => j.name === 'refreshPrs')!
    const rows = () => db.select().from(schema.prs).where(eq(schema.prs.projectId, projectId)).all()

    hide(projectId, 'nav.prs')
    await job.run(projectId)
    expect(gh.calls()).toBe(0)
    expect(rows()).toEqual([])

    hide(projectId)
    await job.run(projectId)
    expect(gh.calls()).toBeGreaterThan(0)
    expect(rows().map((r) => r.number)).toEqual([7])
    expect(repoId).toBeGreaterThan(0)
  })

  it('does not retry a report hidden or off, and writes it once the page is shown', async () => {
    const projectId = newProject('daily job')
    const log = path.join(tmp, `claude-${++count}.jsonl`)
    reports.setReportSettings(
      projectId,
      { cadence: 'daily', prompt: `Bullets.\n[fake-claude-log: ${log}]` },
      'human',
      {},
      new Date(Date.now() - 86_400_000),
    )
    db.insert(schema.activity)
      .values({
        projectId,
        actor: 'human',
        kind: 'ticket',
        text: 'did a thing today',
        createdAt: new Date().toISOString(),
      })
      .run()
    const reportRows = () =>
      db.select().from(schema.reports).where(eq(schema.reports.projectId, projectId)).all()
    const runs = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) : [])
    const work = moduleWork.MODULE_WORK['nav.daily']
    const job = work.jobs.find((j) => j.name === 'retryReportGeneration')!

    hide(projectId, 'nav.daily')
    const hidden = await job.run(projectId)
    expect(hidden).toMatchObject({ message: expect.stringMatching(/hidden or reports are off/) })
    expect(runs()).toEqual([])
    expect(reportRows()).toEqual([])

    hide(projectId)
    const shown = await job.run(projectId)
    expect(shown).toMatchObject({ message: 'claude wrote the report' })
    expect(runs()).toHaveLength(1)
    expect(reportRows()).toHaveLength(1)

    // Reports off: the same job does nothing even though the page shows.
    reports.setReportSettings(projectId, { cadence: 'off' }, 'human')
    await job.run(projectId)
    expect(runs()).toHaveLength(1)
    expect(reportRows()).toHaveLength(1)
  })

  it('refuses a page that gains no job fixture: every job must be walkable', async () => {
    const handled = new Set(['nav.prs:refreshPrs', 'nav.daily:retryReportGeneration'])
    for (const [module, work] of Object.entries(moduleWork.MODULE_WORK))
      for (const job of work.jobs)
        expect(handled.has(`${module}:${job.name}`), `${module}:${job.name}`).toBe(true)
    // And every handled fixture is still declared: a removed job does not leave dead expectations.
    for (const key of handled) {
      const [module, name] = key.split(':') as [keyof typeof moduleWork.MODULE_WORK, string]
      expect(
        moduleWork.MODULE_WORK[module].jobs.some((j) => j.name === name),
        key,
      ).toBe(true)
    }
  })
})
