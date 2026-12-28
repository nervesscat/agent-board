import { execFileSync, execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { beforeAll, describe, expect, it } from 'vitest'

import { COMPLEXITIES, DEFAULT_AGENT_NAMES } from '#/lib/constants'

// The db module opens SQLite at import; point it at a throwaway directory before anything loads it.
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-review-texts-'))

/**
 * What agents are told about who runs which test: the builder runs the related ones and hands their results
 * on, the review reads them, the full suite is CI's, and only a project without CI on pull requests runs it
 * locally, once. No default review has a merge check. The texts are read as an agent gets them.
 */

const HUMAN = 'tester'
const root = path.join(import.meta.dirname, '..', '..')
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8')
const flat = (text: string) => text.replace(/\s+/g, ' ')

let handle: (request: Request) => Promise<Response>
let defaults: typeof import('./defaultAgents')
let projectAgents: typeof import('./projectAgents')
let bundle: Record<string, string>
let projectId = 0
beforeAll(async () => {
  const { api } = await import('./api')
  const { api: guard } = await import('./http')
  const guarded = guard(({ request }: { request: Request }) => api.handle(request, HUMAN))
  handle = (request) => guarded({ request })
  defaults = await import('./defaultAgents')
  projectAgents = await import('./projectAgents')
  const { reviewBundlePaths } = await import('./agents')
  const paths = reviewBundlePaths().filter((p) => p.endsWith('.md'))
  bundle = Object.fromEntries(paths.map((p) => [p, flat(read(`src/server/skill/review/${p}`))]))
  projectId = await newProject()
})

const newProject = async () => {
  const { db, schema } = await import('#/db')
  const id = db.insert(schema.projects).values({ name: 'Acme' }).returning().get().id
  db.insert(schema.repos)
    .values({ projectId: id, name: 'app', repoPath: `/r/${id}` })
    .run()
  return id
}

async function workflowText(preset: string, complexity: string) {
  const res = await handle(
    new Request(
      `http://localhost/api/projects/${projectId}/workflow/effective?preset=${preset}&complexity=${complexity}`,
    ),
  )
  expect(res.status).toBe(200)
  return flat(((await res.json()) as { text: string }).text)
}

let rpcId = 0
async function mcp(method: string, params: Record<string, unknown>) {
  const { handleMcp } = await import('./mcp')
  const request = new Request('http://localhost/api/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
  })
  return ((await (await handleMcp(request, 'claude')).json()) as { result: any }).result
}
async function tool(name: string, args: Record<string, unknown>) {
  const result = await mcp('tools/call', { name, arguments: args })
  expect(result.isError, JSON.stringify(result.content)).toBeFalsy()
  return JSON.parse(result.content[0].text)
}

/** Every text an agent reads outside the workflow, by name; the merge agent's own two files aside. */
async function texts(): Promise<Record<string, string>> {
  const init = { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '0' } }
  const { instructions } = await mcp('initialize', init)
  const { tools } = (await mcp('tools/list', {})) as { tools: { name: string; description: string }[] }
  const { 'agents/feature-review-merge.md': _agent, 'run-reports/merge.md': _report, ...rest } = bundle
  return {
    ...rest,
    'board.md': flat(read('src/server/skill/board.md')),
    'session.md': flat(read('src/server/skill/session.md')),
    'AGENTS.md': flat(read('AGENTS.md')),
    'README.md': flat(read('README.md')),
    'the MCP instructions': flat(instructions),
    ...Object.fromEntries(tools.map((t) => [`the ${t.name} tool`, flat(t.description)])),
    ...Object.fromEntries(
      defaults.DEFAULT_AGENTS.map((a) => [`the ${a.name} agent`, flat(`${a.instructions}\n${a.delegation}`)]),
    ),
  }
}
const SOFTWARE = ['light', 'standard', 'thorough', 'maximum'] as const

describe('the default agents', () => {
  it('have no merge agent, and adding them leaves a merge agent the project has as it is', async () => {
    expect(defaults.DEFAULT_AGENTS.map((a) => a.name)).toEqual([...DEFAULT_AGENT_NAMES])
    expect(DEFAULT_AGENT_NAMES).not.toContain('merge')
    const fresh = await newProject()
    expect(defaults.addDefaultAgents(fresh, HUMAN).added).toEqual([...DEFAULT_AGENT_NAMES])
    const old = await newProject()
    projectAgents.createAgent(old, { name: 'merge', instructions: 'Mine.', delegation: 'Last.' }, HUMAN)
    const before = projectAgents.listAgents(old)[0]
    defaults.addDefaultAgents(old, HUMAN)
    expect(projectAgents.listAgents(old).find((a) => a.name === 'merge')).toEqual(before)
  })

  it('leave a merge report readable, and writable, in a project with no merge agent', async () => {
    const { createTicket } = await import('./features')
    const pid = await newProject()
    const ticket = createTicket(pid, { title: 'work' }, HUMAN)
    const at = { projectId: pid, ticketId: ticket.id }
    const span = await tool('start_span', { ...at, phase: 'merge', round: 1, agent: 'merge' })
    const counts = { conflicts: 1, testsRun: 4, newFailures: 0 }
    const sections = { conflicts: 'One, in the lockfile.' }
    const written = await tool('write_run_report', {
      ...at,
      agent: 'merge',
      runId: span.runId,
      counts,
      sections,
    })
    expect(await tool('get_run_report', { projectId: pid, reportId: written.id })).toMatchObject({
      agent: 'merge',
      counts,
      sections,
    })
    expect(await tool('list_run_reports', { projectId: pid, agent: 'merge' })).toHaveLength(1)
    const { ticketTimeline } = await import('./workTimeline')
    expect(ticketTimeline(ticket.id).timeline.spans).toMatchObject([{ phase: 'merge', agent: 'merge' }])
  })
})

describe('no default review has a merge check', () => {
  it('so no text says a custom workflow takes its review from the preset', async () => {
    const { tools } = (await mcp('tools/list', {})) as { tools: { name: string; description: string }[] }
    const { description } = tools.find((t) => t.name === 'get_project')!
    expect(description).toContain('base (the preset it descends from)')
    expect(description).not.toContain('supplies its review')
  })

  it('in the text of any built-in workflow, at any complexity', async () => {
    for (const preset of [...SOFTWARE, 'content'])
      for (const complexity of COMPLEXITIES)
        expect(await workflowText(preset, complexity), `${preset} ${complexity}`).not.toMatch(
          /merge[- ]check|base check|base unchanged|refute,merge|`merge`|merge (agent|phase)/i,
        )
  })

  it('in any text an agent reads: no list of the default agents or phases names it', async () => {
    for (const [name, text] of Object.entries(await texts())) {
      expect(text, name).not.toMatch(/refute`?\**,?( and)? `?\**merge\b/i)
      expect(text, name).not.toMatch(/six standard phases/)
      if (name === 'skills/feature-review/SKILL.md' || name === 'README.md') continue
      expect(text, name).not.toMatch(/merge[- ]check|merge agent|base unchanged|base_issue=<YES\|NO>\n/i)
    }
    expect(bundle['skills/feature-review/SKILL.md']).toContain(
      '**the standard plan**, `spec,env,verify,hunt,hunt,refute`',
    )
    expect(bundle['skills/feature-review/SKILL.md']).toContain("Only a custom workflow's plan has it")
    for (const file of ['agents/feature-review-merge.md', 'run-reports/merge.md'])
      expect(bundle[file], file).toMatch(/lists the merge check/)
  })
})

describe('the pages in every language', () => {
  const dir = path.join(root, 'src/i18n/locales')
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'))
  it.each(files)(
    '%s names no merge phase in the default team, nor a review that comes with the preset',
    (f) => {
      const text = fs.readFileSync(path.join(dir, f), 'utf8')
      expect(text).not.toContain('<strong>merge</strong>')
      const note = (JSON.parse(text) as { workflowPage: { customNote: string } }).workflowPage.customNote
      expect(note.match(/\{\{base\}\}/g)).toHaveLength(1)
    },
  )
})

describe('the review reads the builder’s test results', () => {
  it('has verify use the change and run no suite, in every text that says what verify does', async () => {
    const verify = bundle['agents/feature-review-verify.md']!
    expect(verify).toContain('**Run no test suite, scoped or full, and no typecheck, lint or formatter.**')
    expect(verify).toContain('You may run one named test to prove one criterion')
    expect(verify).toContain("## Test results (the builder's)")
    expect(verify).not.toMatch(/run the (scoped checks|full suite)|## Test suite/i)
    const skill = bundle['skills/feature-review/SKILL.md']!
    expect(skill).toContain('Verify uses the change and runs no test suite')
    expect(defaults.DEFAULT_AGENTS.find((a) => a.name === 'verify')!.delegation).toContain(
      'It runs no test suite.',
    )
    for (const [name, text] of Object.entries(await texts())) {
      expect(text, name).not.toMatch(/scoped checks from|`scoped`|CI: none|and the test suite's result/)
    }
    for (const preset of SOFTWARE)
      expect(await workflowText(preset, 'mid'), preset).not.toMatch(/`scoped`|its verify phase takes/)
  })

  it('requires the commands, the counts and the commit from the builder, on every build', async () => {
    const parts = [/each command/, /pass and fail counts/, /commit/]
    const builder = defaults.DEFAULT_AGENTS.find((a) => a.name === 'builder')!
    const output = flat(builder.instructions.split('## Output')[1]!.split('## ')[0]!)
    const report = /\*\*selfTests\*\* \(`selfTests`\), required: .*?by hand/.exec(
      bundle['run-reports/builder.md']!,
    )?.[0]
    for (const text of [output, flat(builder.delegation), report ?? ''])
      for (const part of parts) expect(text).toMatch(part)
    expect(output).toContain('**test results** (required')
    for (const [preset, complexity] of [
      ['standard', 'high'],
      ['light', 'mid'],
      ['standard', 'low'],
    ] as const) {
      const text = await workflowText(preset, complexity)
      expect(text).toContain(
        '**test results**: each command it ran, its pass and fail counts, and the commit, which is the head it returns',
      )
      expect(text).toContain('returns its test results at its new head')
      // The gate keeps them for the review, after a fix pass that built nothing too.
      expect(text).toContain('`WORKDIR/02-tests.md`')
      expect(text).toContain('after every build and fix pass')
      expect(text).toContain('None, or for a commit that is not the head, is a gate return')
    }
    expect(await workflowText('standard', 'mid')).toContain('results=<WORKDIR/02-tests.md>')
    const skill = bundle['skills/feature-review/SKILL.md']!
    expect(skill).toContain('| `results=<path>` |')
    expect(skill).toContain('**Test results**, a section of `00-context.md`: the content of `results=`')
    expect(skill).toContain(
      "the **Test results** (a PR's CI read again now) are complete, for this commit, and show no failure but pre-existing ones",
    )
    expect(bundle['skills/feature-review/report-template.md']).toContain('Test results')
  })

  it('takes the results of the pass that committed last, and passes them on through the runner', async () => {
    const thorough = await workflowText('thorough', 'mid')
    expect(thorough).toContain('Write the test results the last pass returned')
    expect(thorough).toContain('Return: the commits, its test results as in the build step, a table')
    expect(thorough).not.toContain('the test results the builder returned')
    const runner = bundle['agents/feature-review-runner.md']!
    expect(runner).toContain('`slots=<dir>`, `build=<path>` and `results=<path>` when the brief gives them')
    expect(runner).toContain('carries `slots=`, `build=` and `results=` verbatim')
    expect(flat(defaults.DEFAULT_AGENTS.find((a) => a.name === 'runner')!.delegation)).toContain(
      "for a branch `results=<path>` (a file with the builder's test results)",
    )
    expect(bundle['agents/feature-review-spec.md']).not.toMatch(/what the verify phase runs/)
    expect(bundle['agents/feature-review-env.md']).toContain(
      'a build or a targeted end-to-end test takes one.',
    )
    expect(bundle['agents/feature-review-env.md']).not.toContain('every other command none')
  })

  it('lets the hunts and refute run a probe or one named test for a candidate, never the tests of the change again', () => {
    const skill = bundle['skills/feature-review/SKILL.md']!
    expect(skill).toContain('No phase runs these tests again')
    expect(skill.match(/only a probe or one named test for one candidate/g)).toHaveLength(3)
    for (const file of ['agents/feature-review-hunt.md', 'agents/feature-review-refute.md'])
      expect(bundle[file], file).toContain('Run only a probe or one named test for one candidate')
    for (const [name, text] of Object.entries(bundle)) expect(text, name).not.toMatch(/focus file's tests/)
  })

  it('gives a stored merge agent the checks its instructions read', () => {
    expect(bundle['skills/feature-review/SKILL.md']).toContain(
      'If `00-env.md` has no **Scoped checks** section, add one first',
    )
  })
})

describe('the full suite and the base branch', () => {
  const NO_CI = /without CI on (its )?pull requests/i

  it('say what a project without CI does in one place, and point to it elsewhere', async () => {
    const dir = path.join(root, 'src/server/skill/workflow')
    const holders = fs
      .readdirSync(dir)
      .filter((f) => NO_CI.test(flat(fs.readFileSync(path.join(dir, f), 'utf8'))))
    expect(holders).toEqual(['ci.md'])
    for (const preset of SOFTWARE) {
      const text = await workflowText(preset, 'mid')
      expect(text.match(/\*\*Without CI on pull requests\*\*/g), preset).toHaveLength(1)
      for (const part of [
        'run the full suite yourself, once, at the end, on the final commit with the base merged in',
        'each suite through the slot script with `--full`',
        'Say a conflict or a failure on the ticket',
        '(the push step again when the base moved since)',
      ])
        expect(text, preset).toContain(part)
      expect(text, preset).not.toMatch(/plain `mkdir`, holder/)
    }
    const others = await texts()
    for (const [name, text] of Object.entries(others)) {
      expect(text, name).not.toMatch(/keeps the full local run|run(s)? the full suite (once|locally)/i)
      if (NO_CI.test(text)) expect(text, name).toMatch(/get_workflow`?('s CI step)? says what to run/)
    }
    for (const name of ['board.md', 'AGENTS.md', 'the MCP instructions']) {
      expect(others[name], name).toMatch(NO_CI)
      // The comment that ticks CI is the CI step's too: no list gives it for the scoped checks.
      expect(others[name], name).toMatch(/comment as the CI step says: that ticks CI/)
      expect(others[name], name).not.toMatch(/checks (of item 2 )?passed on/)
    }
  })

  it('bring the base in once, before the push, with a conflict sent to the builder and CI green after it', async () => {
    for (const preset of SOFTWARE)
      for (const complexity of ['low', 'mid']) {
        const text = await workflowText(preset, complexity)
        const where = `${preset} ${complexity}`
        expect(text.match(/merge `origin\/BASE` into the branch/g), where).toHaveLength(1)
        expect(text, where).toContain('A conflict or a failure goes to the builder, then the gate.')
        expect(text.indexOf('**Bring the base in.**'), where).toBeLessThan(
          text.indexOf('push -u origin <branch>'),
        )
        expect(text, where).toContain('CI green on the final head is required before hand-off')
      }
  })

  it('leave what the base brought out of a later round’s diff and depth, and record the review at the new head', async () => {
    const wf = await workflowText('standard', 'high')
    const range =
      '$(git merge-tree --write-tree <last reviewed sha> <merge-base of base and commit> | head -1) <commit>'
    expect(bundle['skills/feature-review/SKILL.md']).toContain(`\`git diff ${range}\``)
    expect(wf).toContain(`in the worktree \`git diff --numstat ${range}\``)
    expect(wf).toContain('with only the base merged in (after a later push too), record that review')
    expect(wf).toContain("the PR's head SHA as `sha`")
    for (const [name, text] of [...Object.entries(bundle), ['the workflow', wf]] as const)
      expect(text, name).not.toContain('<last reviewed sha>..HEAD')

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-fix-diff-'))
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
        cwd: dir,
        encoding: 'utf8',
      }).trim()
    const commit = (file: string, text: string) => {
      fs.writeFileSync(path.join(dir, file), text)
      git('add', '.')
      git('commit', '-qm', file)
      return git('rev-parse', 'HEAD')
    }
    git('init', '-q', '-b', 'main')
    commit('app.txt', 'one\n')
    git('checkout', '-qb', 'feat')
    const reviewed = commit('app.txt', 'two\n')
    const files = (head: string) =>
      execSync(
        `git diff --name-only ${range}`
          .replace('<last reviewed sha>', reviewed)
          .replace('<merge-base of base and commit>', git('merge-base', 'main', head))
          .replace('<commit>', head),
        { cwd: dir, encoding: 'utf8' },
      ).trim()
    expect(files(commit('fix.txt', 'fix\n'))).toBe('fix.txt')
    git('checkout', '-q', 'main')
    commit('other.txt', 'theirs\n')
    git('checkout', '-q', 'feat')
    git('merge', '-q', '--no-ff', '-m', 'base', 'main')
    expect(files(git('rev-parse', 'HEAD'))).toBe('fix.txt')
    fs.rmSync(dir, { recursive: true, force: true })
  })
})
