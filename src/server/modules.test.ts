import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

// The db module opens SQLite at import; point it at a throwaway directory before anything loads it.
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-modules-')))
process.env.DATA_DIR = path.join(tmp, 'data')
process.env.BOARD_ENV = 'test'
process.env.HOME = process.env.USERPROFILE = tmp
process.env.CLAUDE_HOME = path.join(tmp, 'claude-home')

// claude is the tests' stand-in (e2e/fake-claude.mjs), and gh a script on PATH: the real git/pr code runs.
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
const hold = process.env.FAKE_GH_HOLD
if (hold && fs.existsSync(hold) && !fs.existsSync(process.env.FAKE_GH_RELEASE || '')) {
  const until = Date.now() + 5000
  while (!fs.existsSync(process.env.FAKE_GH_RELEASE || '') && Date.now() < until)
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20)
}
const args = process.argv.slice(2)
if (process.env.FAKE_GH_FAIL) {
  process.stderr.write('gh: authentication failed\\n')
  process.exit(1)
}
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

const DAY_MS = 24 * 60 * 60_000

let db: typeof import('#/db').db
let schema: typeof import('#/db').schema
let projects: typeof import('./projects')
let modules: typeof import('./modules')
let prs: typeof import('./prs')
let features: typeof import('./features')
let reports: typeof import('./reports')
let reportDue: typeof import('./reportDue')
let reportGenerate: typeof import('./reportGenerate')
let housekeeping: typeof import('./alerts/housekeeping')
let evaluate: typeof import('./alerts/evaluate')
let registry: typeof import('./alerts/registry')
let runConfig: typeof import('./runConfig')

beforeAll(async () => {
  ;({ db, schema } = await import('#/db'))
  projects = await import('./projects')
  modules = await import('./modules')
  prs = await import('./prs')
  features = await import('./features')
  reports = await import('./reports')
  reportDue = await import('./reportDue')
  reportGenerate = await import('./reportGenerate')
  housekeeping = await import('./alerts/housekeeping')
  evaluate = await import('./alerts/evaluate')
  registry = await import('./alerts/registry')
  runConfig = await import('./runConfig')
}, 120_000)

afterEach(() => {
  delete process.env.FAKE_GH_LOG
  delete process.env.FAKE_GH_HOLD
  delete process.env.FAKE_GH_RELEASE
  delete process.env.FAKE_GH_PRS
  delete process.env.FAKE_GH_FAIL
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
/** A fresh gh log and PR fixture for one test; returns the log path. */
function fakeGh(opts: { hold?: boolean } = {}) {
  const log = path.join(tmp, `gh-${++ghRuns}.log`)
  const prsFile = path.join(tmp, `gh-prs-${ghRuns}.json`)
  fs.writeFileSync(prsFile, JSON.stringify(PR_FIXTURE))
  process.env.FAKE_GH_LOG = log
  process.env.FAKE_GH_PRS = prsFile
  if (opts.hold) {
    const holdFile = path.join(tmp, `gh-hold-${ghRuns}`)
    const release = path.join(tmp, `gh-release-${ghRuns}`)
    fs.writeFileSync(holdFile, 'hold')
    process.env.FAKE_GH_HOLD = holdFile
    process.env.FAKE_GH_RELEASE = release
    return {
      log,
      release,
      calls: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).length : 0),
    }
  }
  return {
    log,
    release: null,
    calls: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).length : 0),
  }
}

/** A project with a GitHub repo row whose checkout exists on disk. */
function projectWithRepo(label: string): { projectId: number; repoId: number; repoPath: string } {
  const projectId = newProject(label)
  const repoPath = path.join(tmp, `repo-${++count}`)
  fs.mkdirSync(repoPath, { recursive: true })
  const repoId = db
    .insert(schema.repos)
    .values({ projectId, name: 'app', repoPath, baseBranch: 'main', githubRepo: 'acme/app' })
    .returning()
    .get().id
  return { projectId, repoId, repoPath }
}

const prRows = (projectId: number) =>
  db.select().from(schema.prs).where(eq(schema.prs.projectId, projectId)).all()
const prCount = (projectId: number) => prRows(projectId).length

async function waitFor(what: () => boolean, ms = 3000) {
  const until = Date.now() + ms
  while (!what()) {
    if (Date.now() > until) throw new Error('timed out waiting')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

describe('moduleOn', () => {
  it('follows the layout: hidden page off, shown page on, and another project unaffected', () => {
    const projectId = newProject('module helper')
    const other = newProject('other helper')
    expect(modules.moduleOn(projectId, 'nav.daily')).toBe(true)
    expect(modules.moduleOn(projectId, 'nav.prs')).toBe(true)

    hide(projectId, 'nav.daily')
    expect(modules.moduleOn(projectId, 'nav.daily')).toBe(false)
    expect(modules.moduleOn(projectId, 'nav.prs')).toBe(true)
    expect(modules.moduleOn(other, 'nav.daily')).toBe(true)

    hide(projectId)
    expect(modules.moduleOn(projectId, 'nav.daily')).toBe(true)
  })

  it('keeps the locked pages on: Overview and Ongoing features cannot be hidden', () => {
    const projectId = newProject('locked pages')
    projects.updateProject(
      projectId,
      {
        layout: [
          { id: 'nav.overview', area: 'nav', hidden: true },
          { id: 'nav.features', area: 'nav', hidden: true },
        ],
      },
      'human',
    )
    expect(modules.moduleOn(projectId, 'nav.overview')).toBe(true)
    expect(modules.moduleOn(projectId, 'nav.features')).toBe(true)
  })
})

describe('the kinds of a project hide its git-side pages as its layout does', () => {
  it('a project with no software kind gets no PR queue from the gate, the open PR count, or the background refresh', async () => {
    prs.resetPrRefreshes()
    const gh = fakeGh()
    const { projectId } = projectWithRepo('kinds hide prs')
    await prs.refreshPrs(projectId)
    const openPrs = () => projects.listProjects().find((p) => p.id === projectId)!.counts.openPrs
    expect(modules.moduleOn(projectId, 'nav.prs')).toBe(true)
    expect(openPrs()).toBe(1)

    projects.updateProject(projectId, { kinds: ['art'] }, 'human')
    expect(modules.moduleOn(projectId, 'nav.prs')).toBe(false)
    expect(openPrs()).toBe(0)
    const before = gh.calls()
    prs.refreshPrsInBackground(projectId)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(gh.calls()).toBe(before)
  })
})

describe('the PR queue hidden in the layout', () => {
  it('asks nothing of GitHub while hidden, refreshes once shown with no catch-up, and its explicit page refresh still runs', async () => {
    prs.resetPrRefreshes()
    const gh = fakeGh()
    const { projectId } = projectWithRepo('pr hidden refresh')
    hide(projectId, 'nav.prs')

    await prs.refreshPrs(projectId)
    expect(gh.calls()).toBe(0)
    expect(prCount(projectId)).toBe(0)
    prs.refreshPrsInBackground(projectId)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(gh.calls()).toBe(0)

    // Shown: the next background pass refreshes once; a second call inside the throttle asks nothing again.
    hide(projectId)
    prs.refreshPrsInBackground(projectId)
    await prs.refreshPrs(projectId)
    expect(gh.calls()).toBeGreaterThan(0)
    expect(prRows(projectId).map((r) => r.number)).toEqual([7])
    const afterFirst = gh.calls()
    prs.refreshPrsInBackground(projectId)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(gh.calls()).toBe(afterFirst)

    // A person opening the PR queue by its link may still refresh it while the page is hidden.
    hide(projectId, 'nav.prs')
    await prs.listPrs(projectId, { refresh: true })
    expect(gh.calls()).toBeGreaterThan(afterFirst)
  })

  it('drops a background refresh that was in flight when the page was hidden: no PR row, no ticket move, no alert', async () => {
    prs.resetPrRefreshes()
    const gh = fakeGh({ hold: true })
    const { projectId, repoId } = projectWithRepo('pr mid-flight')
    // A row the refresh would reopen, and the PR ticket it would move back to To do.
    const before = db
      .insert(schema.prs)
      .values({
        projectId,
        repoId,
        number: 7,
        title: 'pr seven',
        url: 'https://github.com/acme/app/pull/7',
        author: 'ana',
        headRef: 'feat/7',
        baseRef: 'main',
        headSha: 'abc1234',
        open: false,
        leftAs: 'CLOSED',
        updatedAt: '2026-10-01T10:00:00Z',
        fetchedAt: '2026-10-01T10:00:00Z',
      })
      .returning()
      .get()
    const prTicket = features.createTicket(projectId, { title: 'PR #7: pr seven', repoId }, 'human')
    db.update(schema.tickets)
      .set({ prId: before.id, prNumber: 7, status: 'blocked' })
      .where(eq(schema.tickets.id, prTicket.id))
      .run()
    const ticket = () => db.select().from(schema.tickets).where(eq(schema.tickets.id, prTicket.id)).get()!
    const row = () => db.select().from(schema.prs).where(eq(schema.prs.id, before.id)).get()!

    const running = prs.refreshPrs(projectId)
    await waitFor(() => gh.calls() > 0)
    hide(projectId, 'nav.prs')
    fs.writeFileSync(gh.release!, 'go')
    await running
    expect(row()).toMatchObject({ open: false, fetchedAt: '2026-10-01T10:00:00Z' })
    expect(ticket().status).toBe('blocked')
    expect(prs.prRefreshFailures()).toEqual([])
  })

  it('still refreshes another project that shows the PR queue, even on the same repo checkout', async () => {
    prs.resetPrRefreshes()
    const gh = fakeGh()
    const a = projectWithRepo('pr hidden project')
    const b = projectWithRepo('pr shown project')
    // The same checkout registered for both projects.
    db.update(schema.repos).set({ repoPath: a.repoPath }).where(eq(schema.repos.id, b.repoId)).run()
    hide(a.projectId, 'nav.prs')
    await prs.refreshPrs(a.projectId)
    expect(gh.calls()).toBe(0)
    expect(prCount(a.projectId)).toBe(0)

    await prs.refreshPrs(b.projectId)
    expect(gh.calls()).toBeGreaterThan(0)
    expect(prCount(b.projectId)).toBe(1)
    expect(prCount(a.projectId)).toBe(0)
  })

  it('hides a board GitHub alert failure of a project hiding its PR queue', async () => {
    prs.resetPrRefreshes()
    const gh = fakeGh()
    process.env.FAKE_GH_FAIL = '1'
    const { projectId } = projectWithRepo('pr failed hidden')
    await expect(prs.refreshPrs(projectId)).rejects.toBeDefined()
    expect(prs.prRefreshFailures().map((f) => f.projectId)).toEqual([projectId])
    hide(projectId, 'nav.prs')
    expect(prs.prRefreshFailures()).toEqual([])
    hide(projectId)
    expect(prs.prRefreshFailures().map((f) => f.projectId)).toEqual([projectId])
    expect(gh.calls()).toBeGreaterThan(0)
  })
})

describe('the Daily page hidden or reports off', () => {
  let claudeRuns = 0
  /** A daily project tracked since yesterday with today's activity and a fake claude prompt. */
  function dailyProject(label: string, mode = 'good') {
    const projectId = newProject(label)
    const log = path.join(tmp, `claude-${++claudeRuns}.jsonl`)
    reports.setReportSettings(
      projectId,
      {
        cadence: 'daily',
        prompt: `Bullets.\n[fake-claude-log: ${log}]\n[fake-claude: ${mode}]`,
      },
      'human',
      {},
      new Date(Date.now() - DAY_MS),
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
    const runs = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) : [])
    return { projectId, runs }
  }
  const periodOfNow = () =>
    `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}-${String(new Date().getDate()).padStart(2, '0')}`

  it('raises no report-due or report-failed alert and reminds nothing while hidden or off, and returns when shown', async () => {
    const { projectId } = dailyProject('daily alerts hidden', 'fail')
    // A failed generation leaves a standing failure and its alert while the page shows.
    await expect(reportGenerate.generateReport(projectId, {}, new Date())).rejects.toBeDefined()
    expect(reportGenerate.standingFailure(projectId)).not.toBeNull()
    expect(housekeeping.checkReportFailed(ctxOf(projectId))).not.toEqual([])
    const failed = await evaluate.evaluateAlerts({
      projectId,
      type: 'report-generation-failed',
    })
    expect(failed.started).toHaveLength(1)
    const id = failed.started[0]!.id

    hide(projectId, 'nav.daily')
    expect(reportGenerate.standingFailure(projectId)).toBeNull()
    expect(housekeeping.checkReportFailed(ctxOf(projectId))).toEqual([])
    expect(housekeeping.checkReportDue(ctxOf(projectId))).toEqual([])
    expect(reportDue.reportDueFor(projectId, new Date())).toBeNull()
    const gone = await evaluate.evaluateAlerts({ projectId, type: 'report-generation-failed' })
    expect(gone.resolved.map((r) => r.id)).toEqual([id])

    // Shown again: the standing failure is back and its alert starts again as new.
    hide(projectId)
    expect(reportGenerate.standingFailure(projectId)).not.toBeNull()
    const back = await evaluate.evaluateAlerts({ projectId, type: 'report-generation-failed' })
    expect(back.started.map((r) => r.id)).toEqual([id])

    // Reports off: nothing either, whatever the layout.
    reports.setReportSettings(projectId, { cadence: 'off' }, 'human')
    expect(reportGenerate.standingFailure(projectId)).toBeNull()
    expect(housekeeping.checkReportFailed(ctxOf(projectId))).toEqual([])
    expect(housekeeping.checkReportDue(ctxOf(projectId))).toEqual([])
    expect(reportDue.reportDueFor(projectId, new Date())).toBeNull()
  })

  it('runs no retry generation while hidden or off, and discards a retry that finishes after the page is hidden or reports go off', async () => {
    const { projectId, runs } = dailyProject('daily retry discard', 'slow 300')
    const period = periodOfNow()

    // Hidden before it starts: no claude run, no report, no failure.
    hide(projectId, 'nav.daily')
    const hiddenStart = await housekeeping.retryReportGeneration(projectId, period, new Date())
    expect(hiddenStart.message).toMatch(/hidden or reports are off/)
    expect(runs()).toEqual([])
    expect(reports.reportVersions(projectId, period)).toEqual([])
    expect(reportGenerate.generationState(projectId).error).toBeNull()

    // Shown: the retry starts, and the page is hidden while claude is still running.
    hide(projectId)
    const running = housekeeping.retryReportGeneration(projectId, period, new Date())
    await waitFor(() => runs().length > 0)
    hide(projectId, 'nav.daily')
    const discarded = await running
    expect(discarded.message).toMatch(/discarded/)
    expect(reports.reportVersions(projectId, period)).toEqual([])
    expect(reportGenerate.generationState(projectId).error).toBeNull()
    expect(reportGenerate.standingFailure(projectId)).toBeNull()

    // Reports off while a retry runs: also discarded, with no failure kept.
    hide(projectId)
    const runningOff = housekeeping.retryReportGeneration(projectId, period, new Date())
    await waitFor(() => runs().length > 1)
    reports.setReportSettings(projectId, { cadence: 'off' }, 'human')
    const off = await runningOff
    expect(off.message).toMatch(/discarded/)
    expect(db.select().from(schema.reports).where(eq(schema.reports.projectId, projectId)).all()).toEqual([])
    expect(reportGenerate.standingFailure(projectId)).toBeNull()
    const offStart = await housekeeping.retryReportGeneration(projectId, period, new Date())
    expect(offStart.message).toMatch(/hidden or reports are off/)
    expect(runs()).toHaveLength(2)
  })

  it('lets a person generate a report explicitly on the page opened by its link while Daily is hidden', async () => {
    const { projectId } = dailyProject('daily explicit hidden')
    hide(projectId, 'nav.daily')
    const period = periodOfNow()
    const report = await reportGenerate.generateReport(projectId, {}, new Date())
    expect(report).toMatchObject({ projectId, cadence: 'daily', period })
    expect(reports.reportVersions(projectId, period)).toHaveLength(1)
    expect(housekeeping.checkReportDue(ctxOf(projectId))).toEqual([])
  })
})

const ctxOf = (projectId: number) => ({
  projectId,
  now: () => Date.now(),
  projects: { list: () => [], get: () => undefined },
})

describe('hidden pages and the MCP tools of their work', () => {
  let rpcId = 0
  async function callTool(name: string, args: Record<string, unknown>) {
    const { handleMcp } = await import('./mcp')
    const res = await handleMcp(
      new Request('http://localhost/api/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: ++rpcId,
          method: 'tools/call',
          params: { name, arguments: args },
        }),
      }),
      'claude',
    )
    const { result } = (await res.json()) as {
      result: { isError?: boolean; content: { text: string }[] }
    }
    return {
      error: !!result.isError,
      text: result.content[0]!.text,
      data: result.isError ? null : (JSON.parse(result.content[0]!.text) as any),
    }
  }
  const refused = (out: { error: boolean; text: string }, tool: string, page: string) => {
    expect(out.error, out.text).toBe(true)
    expect(out.text).toContain(`The ${page} page is hidden in this project's layout`)
    expect(out.text).toContain(`${tool} is off`)
  }

  it('refuses PR queue tools while hidden and lets them work when shown', async () => {
    const { projectId, repoId } = projectWithRepo('pr tools hidden')
    // No GitHub remote: the queue's read has nothing to fetch, so these tools never call gh.
    db.update(schema.repos).set({ githubRepo: null }).where(eq(schema.repos.id, repoId)).run()
    features.createTicket(projectId, { title: 't', repoId }, 'human')
    const pr = db
      .insert(schema.prs)
      .values({
        projectId,
        repoId,
        number: 7,
        title: 'pr seven',
        url: 'https://github.com/acme/app/pull/7',
        author: 'ana',
        involvesMe: true,
        waitingOn: 'me',
        reviewStage: 'pending',
        hold: false,
        open: true,
        headRef: 'feat/7',
        baseRef: 'main',
        headSha: 'abc1234',
        updatedAt: new Date().toISOString(),
        fetchedAt: new Date().toISOString(),
      })
      .returning()
      .get()
    const review = db
      .insert(schema.reviewResults)
      .values({
        projectId,
        repoId,
        prNumber: 7,
        sha: 'abc1234',
        verdict: 'SHIP',
        summaryMd: 'ok',
        author: 'claude',
        round: 1,
        findings: [
          {
            id: 'f1',
            title: 'a finding',
            severity: 'minor',
            verdict: 'reproduced',
            origin: 'original-build',
            finder: 'hunt-a',
            round: 1,
            fixedIn: null,
          },
        ],
      })
      .returning()
      .get()
    const calls: [string, Record<string, unknown>][] = [
      ['list_prs', { projectId }],
      ['set_pr_hold', { prId: pr.id, hold: true }],
      ['post_review_result', { projectId, prNumber: 7, sha: 'abc1234', verdict: 'SHIP', summaryMd: 'ok' }],
      ['set_finding_fixed', { projectId, resultId: review.id, findingId: 'f1', fixedIn: null }],
    ]
    hide(projectId, 'nav.prs')
    for (const [name, args] of calls) refused(await callTool(name, args), name, 'PR queue')
    hide(projectId)
    for (const [name, args] of calls) {
      const out = await callTool(name, args)
      expect(out.error, `${name}: ${out.text}`).toBe(false)
    }
    // The read-only review lookups stay open while the queue is hidden.
    hide(projectId, 'nav.prs')
    expect((await callTool('list_review_results', { projectId })).error).toBe(false)
    expect((await callTool('get_review_result', { resultId: review.id })).error).toBe(false)
  })

  it('refuses the Daily report tools while hidden and lets them work when shown', async () => {
    const projectId = newProject('daily tools hidden')
    reports.setReportSettings(projectId, { cadence: 'daily' }, 'human')
    const calls: [string, Record<string, unknown>][] = [
      ['daily_report', { projectId }],
      ['post_daily_summary', { projectId, body: 'Done.' }],
      ['get_report_settings', { projectId }],
      ['set_report_settings', { projectId, alertMinutes: 15 }],
      ['post_report', { projectId, body: 'Done.' }],
      ['list_reports', { projectId }],
    ]
    hide(projectId, 'nav.daily')
    for (const [name, args] of calls) refused(await callTool(name, args), name, 'Daily')
    hide(projectId)
    for (const [name, args] of calls) {
      const out = await callTool(name, args)
      expect(out.error, `${name}: ${out.text}`).toBe(false)
    }
  })

  it('refuses the cleanup tools while hidden and lets them work when shown', async () => {
    const projectId = newProject('cleanup tools hidden')
    hide(projectId, 'nav.cleanup')
    refused(await callTool('cleanup_report', { projectId }), 'cleanup_report', 'Cleanup')
    const item = { ticketId: 999_999, branch: 'feat/x', kind: 'local', sha: null }
    refused(await callTool('cleanup_delete', { projectId, items: [item] }), 'cleanup_delete', 'Cleanup')
    hide(projectId)
    expect((await callTool('cleanup_report', { projectId })).error).toBe(false)
    const deleted = await callTool('cleanup_delete', { projectId, items: [item] })
    expect(deleted.error, deleted.text).toBe(false)
    expect(deleted.data[0]).toMatchObject({ ok: false, outcome: 'refused' })
  })

  it('refuses the preview start tools while hidden (and start_run only for preview runs) and lets them through when shown', async () => {
    const { projectId, repoId, repoPath } = projectWithRepo('preview tools hidden')
    const ticket = features.createTicket(projectId, { title: 'previewed', repoId }, 'human')
    const workspace = features.addWorkspace(ticket.id, { name: 'wt', path: repoPath }, 'human')
    const preview = runConfig.createRunConfig(
      repoId,
      { name: 'Preview', type: 'preview', start: 'echo ok' },
      'human',
    )
    const job = runConfig.createRunConfig(repoId, { name: 'Worker', type: 'job', start: 'echo ok' }, 'human')

    hide(projectId, 'nav.previews')
    refused(await callTool('start_preview', { workspaceId: workspace.id }), 'start_preview', 'Previews')
    refused(await callTool('preview_branch', { ticketId: ticket.id }), 'preview_branch', 'Previews')
    refused(await callTool('start_run', { ticketId: ticket.id, run: preview.id }), 'start_run', 'Previews')
    refused(await callTool('start_run', { ticketId: ticket.id, all: true }), 'start_run', 'Previews')
    // A job run is not the Previews page's work: it is not refused for the hidden page.
    const jobOut = await callTool('start_run', { ticketId: ticket.id, run: job.id })
    expect(jobOut.text).not.toMatch(/page is hidden in this project's layout/)

    hide(projectId)
    for (const [name, args] of [
      ['start_preview', { workspaceId: workspace.id }],
      ['preview_branch', { ticketId: ticket.id }],
      ['start_run', { ticketId: ticket.id, run: preview.id }],
    ] as [string, Record<string, unknown>][]) {
      const out = await callTool(name, args)
      expect(out.text).not.toMatch(/page is hidden in this project's layout/)
    }
    // stop_preview, list_runs, preview_link and remove_workspace are cleanup, not page work: never refused for it.
    hide(projectId, 'nav.previews')
    expect((await callTool('list_runs', { ticketId: ticket.id })).text).not.toMatch(/page is hidden/)
    expect((await callTool('remove_workspace', { workspaceId: workspace.id })).error).toBe(false)
  })

  it('refuses nothing for a project that shows its pages, and notes the hidden Daily in the agent instructions', async () => {
    expect(registry.allAlertTypes().every((t) => 'module' in t)).toBe(true)
    const { handleMcp } = await import('./mcp')
    const res = await handleMcp(
      new Request('http://localhost/api/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: ++rpcId,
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
    const { result } = (await res.json()) as { result: { instructions: string } }
    expect(result.instructions).toContain('Hidden pages:')
    expect(result.instructions).toContain('reportDue is null while Daily is hidden')
    expect(result.instructions).toContain('list_prs, set_pr_hold, post_review_result')
  })
})
