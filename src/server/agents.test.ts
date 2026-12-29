import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { AGENT_CLIENTS } from '#/lib/constants'
import type { ReviewSkillsStatus, SkillFileDiff } from './agents'

// OpenCode's folders follow XDG_CONFIG_HOME: these tests pin the home's folders, whatever the shell sets.
let shellXdg: string | undefined
beforeAll(() => {
  shellXdg = process.env.XDG_CONFIG_HOME
  delete process.env.XDG_CONFIG_HOME
})
afterAll(() => {
  if (shellXdg !== undefined) process.env.XDG_CONFIG_HOME = shellXdg
})

// The db module opens SQLite at import; point it at a throwaway directory before anything loads it.
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-test-'))
// The user-wide .claude the review skills are checked in: a folder of the test's own, not there at first.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-home-'))
process.env.CLAUDE_HOME = path.join(home, '.claude')

let agents: typeof import('./agents')
beforeAll(async () => {
  agents = await import('./agents')
  const { db, schema } = await import('#/db')
  const projectId = db.insert(schema.projects).values({ name: 'Acme | web' }).returning().get().id
  db.insert(schema.repos)
    .values({
      projectId,
      name: 'front',
      repoPath: '/home/me/acme-frontend/',
      githubRepo: 'acme/acme-frontend',
    })
    .run()
})

describe('the board skill', () => {
  it('fills in the board URL and carries no projects or repos', () => {
    const skill = agents.renderSkill('claude', undefined, agents.addressFor(false))
    expect(skill).not.toMatch(/\{\{[A-Z_]+\}\}/)
    expect(skill).toMatch(/^---\nname: board\n/)
    expect(skill).not.toContain('acme-frontend')
    expect(skill).not.toContain('Acme | web')
    expect(skill).not.toContain('| projectId | repoId |')
    expect(skill).toContain(
      'claude mcp add --transport http --scope user board http://localhost:47100/api/mcp',
    )
  })

  it('has every CLI find its project with find_project, and never list_projects', () => {
    for (const client of AGENT_CLIENTS) {
      const skill = agents.renderSkill(client, undefined, agents.addressFor(false))
      const section = skill.slice(skill.indexOf('## 1. Your project'), skill.indexOf('## 2. Pick up work'))
      expect(skill, client).not.toMatch(/\{\{[A-Z_]+\}\}/)
      expect(section, client).toContain('call `find_project` with')
      expect(section, client).toContain('`git remote get-url origin`')
      expect(section, client).toContain('`git rev-parse --show-toplevel`')
      expect(section, client).toContain('Do not call `list_projects`')
      expect(section, client).toContain("never read or\nwrite another project's tickets")
      expect(section, client).toContain('ask which\n  repo')
      expect(section, client).toContain('ask the human which one; do not pick')
      expect(section, client).toContain(
        'say the repo has no board project and stop using the board for it. Do not\n  guess from other projects and do not create one.',
      )
      // Nothing in it can go stale: no table to check the project against, nothing to copy again.
      expect(skill, client).not.toContain('the table')
      expect(skill, client).not.toContain('copy the skill again')
    }
  })

  it('points each CLI at its own MCP setup', () => {
    expect(agents.renderSkill('codex', undefined, agents.addressFor(false))).toContain('~/.codex/config.toml')
    expect(agents.renderSkill('opencode', undefined, agents.addressFor(false))).toContain(
      '~/.config/opencode/opencode.json',
    )
  })
})

describe('the session skill', () => {
  const file = path.join(import.meta.dirname, 'skill', 'session.md')
  const onDisk = () => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n')

  it('is one file with its frontmatter, names /session and has no token to fill in', () => {
    const skill = agents.sessionSkill()
    expect(skill).toMatch(/^---\nname: session\n/)
    expect(skill).toContain('user-invocable: true')
    expect(skill).toContain('description:')
    expect(skill).toContain("For the agent in the human's conversation only")
    expect(skill).toContain('/session')
    expect(skill).not.toMatch(/\{\{[A-Z_]+\}\}/)
    expect(skill).not.toContain('TODO')
    expect(skill).toBe(onDisk())
  })

  it('is the orchestrator protocol: the brief, delegation, quiet, writing, one shape and the close', () => {
    const skill = agents.sessionSkill()
    for (const text of [
      // The opening brief.
      'finished yesterday',
      'in progress',
      'what waits on the human',
      'what is next',
      'get_summary',
      'handful of lines',
      'no ticket bodies',
      // Staying with the human, and the one exception.
      'no repo edits',
      'the human explicitly asks you to do by hand',
      'you say so',
      // Every start is a delegation.
      'Do not start the ticket yourself',
      'one background agent per named ticket',
      'todo-review',
      'todo-review-ticket',
      'feature-review',
      'in no worktree',
      // Quiet about delegated work.
      'By default, say nothing about how the work went',
      'very important',
      'plain terms',
      'not ordinary findings a round already fixed',
      // How it writes.
      'No code, file, module or function names',
      'answer first',
      'detail stays on the board, with a link',
      // One message shape, and where its list lives.
      'Needs you',
      'Running',
      'never reused',
      'Every message uses it',
      'leaves only when',
      'points at it',
      '~/.agent-session/<projectId>.md',
      // The backstop.
      'a ticket still in progress whose work is done',
      'work.open',
      'set_task_done',
      'Routine updates stay',
      // Stalls.
      'The agent broke',
      'stopped on purpose',
      "never restart without the human's yes",
      // The close.
      'what got done',
      'what is still running',
      'needs-you',
      'cleanup_report',
      'cleanup_delete',
      'stop_run',
      'stop_preview',
      'never touched',
      // The mechanics live in the other texts.
      'board skill',
    ])
      expect(skill, text).toContain(text)
  })

  it('relays a send-back from the chat with the human’s words and the closest of the three reasons', () => {
    const skill = agents.sessionSkill()
    for (const text of [
      'relay_send_back',
      'set_send_back_checks',
      'defect',
      'misread',
      'new-ask',
      'their words verbatim',
      'never record a send-back as your own move',
    ])
      expect(skill, text).toContain(text)
  })

  it('opens with step 0: look at what is live before picking anything up, and stay visible', () => {
    const skill = agents.sessionSkill()
    const step = skill.indexOf('## Step 0')
    const brief = skill.indexOf('## Opening: the brief')
    // Before the opening brief, early in the skill.
    expect(step).toBeGreaterThan(skill.indexOf('# Session'))
    expect(step).toBeLessThan(brief)
    const stepText = skill.slice(step, brief)
    // The tool, and the four things to do with it.
    expect(stepText).toContain('get_live_work')
    expect(stepText).toContain('Before anything else, call it')
    expect(stepText).toContain('Do not take or duplicate a ticket a live entry names')
    expect(stepText).toContain('Pick up what nobody holds')
    expect(stepText).toContain('Say in your first message')
    // And that silence in it is not proof nobody is working.
    expect(stepText).toContain('not proof that nobody is working')
    // The timeline is what makes a session visible to the next one.
    expect(skill.slice(step)).toContain('heartbeat')
    expect(skill.slice(step)).toContain('visible to the next one')
    // Served as it is on disk.
    expect(skill).toBe(onDisk())
  })

  it('is served to the human and to agents alike, verbatim and never cached, with no parameters', async () => {
    const { api } = await import('./api')
    const route = 'http://localhost/api/agent-setup/session-skill'
    const want = onDisk()
    const read = async (url: string, headers: Record<string, string> = {}) => {
      const res = await api.handle(new Request(url, { headers }), 'claude')
      expect(res.status).toBe(200)
      expect(res.headers.get('content-type')).toBe('text/markdown; charset=utf-8')
      expect(res.headers.get('cache-control')).toBe('no-store')
      return (await res.text()).replace(/\r\n/g, '\n')
    }
    expect(await read(route)).toBe(want)
    expect(await read(route, { authorization: 'Bearer token-of-agent' })).toBe(want)
    // No parameter changes it: the same text for every client and without one.
    expect(await read(`${route}?client=codex`)).toBe(want)
    expect(await read(route, { 'x-test-actor': 'human:enrique' })).toBe(want)
  })

  it('stays out of the review bundle and the MCP instructions', () => {
    expect(agents.reviewBundlePaths().some((p) => p.includes('session'))).toBe(false)
    expect(agents.reviewBundle().toString('utf8')).not.toContain('name: session')
    const mcp = fs.readFileSync(path.join(import.meta.dirname, 'mcp.ts'), 'utf8')
    expect(mcp.slice(mcp.indexOf('const INSTRUCTIONS'), mcp.indexOf('const STATUS'))).not.toContain(
      '/session',
    )
  })
})

describe('the golden rules skill', () => {
  const inBundle = 'skills/golden-rules/SKILL.md'
  const file = path.join(import.meta.dirname, 'skill', 'review', ...inBundle.split('/'))
  const onDisk = () => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n')
  /** The text of rule `n`: from its heading to the next heading. */
  const rule = (n: number) => {
    const skill = agents.goldenRulesSkill()
    const start = skill.search(new RegExp(`^### ${n}\\. `, 'm'))
    expect(start, `rule ${n}`).toBeGreaterThan(-1)
    const rest = skill.slice(start + 4)
    const end = rest.search(/^##+ /m)
    return end === -1 ? rest : rest.slice(0, end)
  }
  const section = (heading: string) => {
    const skill = agents.goldenRulesSkill()
    const start = skill.indexOf(`\n## ${heading}\n`)
    expect(start, heading).toBeGreaterThan(-1)
    return start
  }

  it('is one file with its frontmatter, names /golden-rules and can be typed as a command', () => {
    const skill = agents.goldenRulesSkill()
    expect(skill).toMatch(/^---\nname: golden-rules\ndescription: ".+"\nuser-invocable: true\n---\n/)
    expect(skill).not.toContain('\r')
    expect(skill).not.toMatch(/\{\{[A-Z_]+\}\}/)
    // Served as it is on disk: the bundle's file is the one copy in the repo.
    expect(skill).toBe(onDisk())
    const copies = fs
      .readdirSync(path.join(import.meta.dirname, '..'), { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile() && e.name === 'SKILL.md' && path.basename(e.parentPath) === 'golden-rules')
    expect(copies.map((e) => path.join(e.parentPath, e.name))).toEqual([file])
  })

  it('opens with the four rules that come first, each with its reason and what not to do', () => {
    const skill = agents.goldenRulesSkill()
    const four = [
      '### 1. Many items to choose from: one dropdown with search, loaded as it scrolls, at a fixed height',
      '### 2. Little text: a button is an icon with a tooltip',
      '### 3. Simple and direct: few elements, the rest shown when needed',
      '### 4. Remember state: the page is as the person left it',
    ]
    const first = section('The four that come first')
    const experience = section('Experience')
    let at = first
    for (const [i, heading] of four.entries()) {
      const found = skill.indexOf(`\n${heading}\n`)
      expect(found, heading).toBeGreaterThan(at)
      expect(found, heading).toBeLessThan(experience)
      at = found
      const text = rule(i + 1)
      expect(text, heading).toContain('- **Why:**')
      expect(text, heading).toContain("- **Don't:**")
      // The do is its bullets: at least three besides the reason and the don't.
      expect(text.match(/^- (?!\*\*)/gm)!.length, heading).toBeGreaterThanOrEqual(3)
    }
    expect(rule(1)).toContain('A search field')
    expect(rule(1)).toContain('fixed maximum height')
    expect(rule(2)).toContain('`aria-label`')
    expect(rule(4)).toContain('lives in the URL')
  })

  it("marks the exceptions to the button rule as the agent's own suggestions, two and no other", () => {
    const text = rule(2)
    const at = text.indexOf(
      "- **Suggested exceptions** (the agent's own, for the human to keep or strike; use no other):",
    )
    expect(at).toBeGreaterThan(-1)
    const exceptions = text.slice(at).match(/^ {2}\d\. /gm)
    expect(exceptions).toEqual(['  1. ', '  2. '])
    expect(text.slice(at)).toContain('The button that confirms what cannot be undone says it in words')
    expect(text.slice(at)).toContain('Words stay where they are the content, not a button')
  })

  it('numbers its rules 1 to 27 with no gap, in its four sections; rules 21 to 27 sit in Experience after 14', () => {
    const skill = agents.goldenRulesSkill()
    const numbers = [...skill.matchAll(/^### (\d+)\. /gm)].map((m) => Number(m[1]))
    // The numbers are IDs (GR-n names in tickets and reviews), so rules 21 to 27 are added at the end of their section.
    expect(numbers).toEqual([
      ...Array.from({ length: 14 }, (_, i) => i + 1),
      21,
      22,
      23,
      24,
      25,
      26,
      27,
      15,
      16,
      17,
      18,
      19,
      20,
    ])
    expect([...numbers].sort((a, b) => a - b)).toEqual(Array.from({ length: 27 }, (_, i) => i + 1))
    const sections = [...skill.matchAll(/^## (.+)$/gm)].map((m) => m[1])
    expect(sections).toEqual([
      'The four that come first',
      'Experience',
      'Engineering that keeps it reliable',
      'Done',
      'The check',
    ])
    const starts = sections.map((s) => section(s))
    const within = (n: number) => {
      const at = skill.search(new RegExp(`^### ${n}\\. `, 'm'))
      return sections[starts.filter((s) => s < at).length - 1]
    }
    for (let n = 1; n <= 4; n++) expect(within(n), String(n)).toBe('The four that come first')
    for (let n = 5; n <= 14; n++) expect(within(n), String(n)).toBe('Experience')
    expect(within(21)).toBe('Experience')
    expect(within(22)).toBe('Experience')
    expect(within(23)).toBe('Experience')
    expect(within(24)).toBe('Experience')
    expect(within(25)).toBe('Experience')
    expect(within(26)).toBe('Experience')
    expect(within(27)).toBe('Experience')
    for (let n = 15; n <= 19; n++) expect(within(n), String(n)).toBe('Engineering that keeps it reliable')
    expect(within(20)).toBe('Done')
    // Every rule is a list of statements to check, not prose alone.
    for (let n = 1; n <= 27; n++) expect(rule(n), String(n)).toMatch(/^- /m)
  })

  it('states its rule count in words, matching the highest rule and the check table, so a new rule changes all three', () => {
    const skill = agents.goldenRulesSkill()
    const highest = Math.max(...[...skill.matchAll(/^### (\d+)\. /gm)].map((m) => Number(m[1])))
    expect(highest).toBe(27)
    expect(skill).toContain('Twenty-seven rules')
    const rows = [...skill.slice(section('The check')).matchAll(/^\| (\d+) +\| .+? +\| [\d, ]+? +\|$/gm)]
    expect(rows).toHaveLength(23)
  })

  it('covers each area a complete set needs with a rule of its own', () => {
    const titles = new Map(
      [...agents.goldenRulesSkill().matchAll(/^### (\d+)\. (.+)$/gm)].map((m) => [Number(m[1]), m[2]!]),
    )
    for (const [area, n] of [
      ['Every state is designed: empty, loading, done, failed', 5],
      ['Defaults do the work; automatic means no manual step', 6],
      ['Same thing, same look, same place', 7],
      ['Answer every action at once; undo beats "are you sure?"', 8],
      ['Keyboard, focus and screen readers', 9],
      ['A phone, both themes, less motion', 10],
      ['Speed a person can feel', 11],
      ["Words: plain, short, the person's own", 12],
      ['Errors a person can act on', 13],
      ['Never lose what a person typed', 14],
      ['Done means seen working', 20],
    ] as const)
      expect(titles.get(n), String(n)).toBe(area)
    expect(rule(10)).toContain('390 px')
    expect(rule(10)).toContain('`prefers-reduced-motion`')
    expect(rule(20)).toContain('screenshots')
    expect(rule(20)).toContain('a preview the human can open')
    expect(rule(20)).toContain('**Rules I bent**')
    expect(rule(20)).toContain('**Extras I added**')
    expect(rule(24)).toContain('nested')
  })

  it('ends in a check of yes or no questions, each naming the rules it checks, and names a finding GR-n', () => {
    const skill = agents.goldenRulesSkill()
    const check = skill.slice(section('The check'))
    expect(check).toContain('Each line is yes or no, and every rule has a line.')
    expect(check.replace(/\s+/g, ' ')).toContain(
      'Lines 4 and 15 are also answered from the diff: one home for the state (rule 16), a check per behaviour (rule 19).',
    )
    const rows = [...check.matchAll(/^\| (\d+) +\| (.+?) +\| ([\d, ]+?) +\|$/gm)]
    expect(rows.map((r) => Number(r[1]))).toEqual(Array.from({ length: 23 }, (_, i) => i + 1))
    const named = new Set<number>()
    for (const [, n, question, rules] of rows) {
      expect(question, n).toMatch(/\?$/)
      for (const r of rules!.split(',').map((x) => Number(x.trim()))) {
        expect(r, `row ${n}`).toBeGreaterThanOrEqual(1)
        expect(r, `row ${n}`).toBeLessThanOrEqual(27)
        named.add(r)
      }
    }
    // Every rule has a line: rule 16 on line 4 and rule 19 on line 15, the two also answered from the diff.
    expect([...named].sort((a, b) => a - b)).toEqual(Array.from({ length: 27 }, (_, i) => i + 1))
    const rulesOf = (line: number) => rows.find((r) => Number(r[1]) === line)![3]
    expect(rulesOf(4)).toBe('4, 16')
    expect(rulesOf(15)).toBe('19')
    expect(rulesOf(16)).toBe('20')
    expect(rulesOf(17)).toBe('21')
    expect(rulesOf(18)).toBe('22')
    expect(rulesOf(19)).toBe('23')
    expect(rulesOf(20)).toBe('24')
    expect(rulesOf(21)).toBe('25')
    expect(rulesOf(22)).toBe('26')
    expect(rulesOf(23)).toBe('27')
    expect(skill).toContain(
      'A broken rule is a finding:\n  `GR-<number>`, the page, the steps, what the person sees.',
    )
  })

  it('names only components, files and commands this repo has', () => {
    const skill = agents.goldenRulesSkill()
    const repo = path.join(import.meta.dirname, '..', '..')
    const source = (p: string) => fs.readFileSync(path.join(repo, ...p.split('/')), 'utf8')
    const defined: [string, string, RegExp][] = [
      ['`TagFilter`', 'src/routes/projects.$id.features.index.tsx', /function TagFilter\(/],
      ['`ComboboxContent`', 'src/components/ui/combobox.tsx', /function ComboboxContent\(/],
      [
        '`max-h-[min(20rem,var(--available-height))]`',
        'src/components/ui/combobox.tsx',
        /max-h-\[min\(20rem,var\(--available-height\)\)\]/,
      ],
      ['`Tip`', 'src/components/ui/tooltip.tsx', /\bTip\b/],
      ['`Empty`', 'src/components/Empty.tsx', /export function Empty\(/],
      ['`CopyBlock`', 'src/components/AgentPicker.tsx', /export function CopyBlock\(/],
      ['`DelayedLoading`', 'src/components/Loading.tsx', /export function DelayedLoading\(/],
      ['`Loading`', 'src/components/Loading.tsx', /export function Loading\(/],
      ['`TicketSkeleton`', 'src/components/TicketSkeleton.tsx', /export function TicketSkeleton\(/],
      [
        '`useRestoreRemembered` (`src/lib/remembered.ts`)',
        'src/lib/remembered.ts',
        /export function useRestoreRemembered\b/,
      ],
      ['`stamp`', 'src/lib/format.ts', /export (function|const) stamp\b/],
      ['`e2e/phone.spec.ts`', 'e2e/phone.spec.ts', /width: 390, height: 844/],
      ['`pnpm bench`', 'package.json', /"bench": /],
      ['`pnpm check:i18n`', 'package.json', /"check:i18n": /],
      ['`AgentIdentities`', 'src/components/AgentIdentities.tsx', /export function AgentIdentities\(/],
    ]
    for (const [name, where, definition] of defined) {
      expect(skill, name).toContain(name)
      expect(source(where), `${name} in ${where}`).toMatch(definition)
    }
    // The examples the rules quote are as the code has them: one label for the eye button's tooltip and
    // its accessible name, and the refusal's own words.
    expect(rule(2).replace(/\s+/g, ' ')).toContain(
      "the eye button that shows or hides a token's agents in Settings (`AgentIdentities`) is one icon whose `Tip` and `aria-label` are the same words",
    )
    const identities = source('src/components/AgentIdentities.tsx')
    expect(identities).toMatch(
      /<Tip content=\{label\}>[\s\S]{0,400}?aria-label=\{label\}[\s\S]{0,200}?<Eye aria-hidden \/>/,
    )
    const refusal = 'reports are off for this project: turn them on first (report settings)'
    expect(rule(13).replace(/\s+/g, ' ')).toContain(`a refused report says "${refusal}"`)
    expect(source('src/server/reports.ts')).toContain(`'${refusal}'`)
  })

  it('is in the review bundle, its list and its tar, with the bytes served', async () => {
    expect(agents.reviewBundlePaths()).toContain(inBundle)
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'golden-rules-'))
    fs.writeFileSync(path.join(out, 'b.tar'), agents.reviewBundle())
    execFileSync('tar', ['-xf', 'b.tar'], { cwd: out })
    expect(fs.readFileSync(path.join(out, inBundle)).equals(fs.readFileSync(file))).toBe(true)

    const { api } = await import('./api')
    const list = await api.handle(
      new Request('http://localhost/api/agent-setup/review-skills?list'),
      'claude',
    )
    expect(list.status).toBe(200)
    expect(await list.text()).toContain(inBundle)
    const tar = await api.handle(new Request('http://localhost/api/agent-setup/review-skills'), 'claude')
    expect(Buffer.from(await tar.arrayBuffer()).equals(agents.reviewBundle())).toBe(true)
  })

  it('is served to the human and to agents alike, verbatim and never cached, with no parameters', async () => {
    const { api } = await import('./api')
    const route = 'http://localhost/api/agent-setup/golden-rules-skill'
    const want = onDisk()
    const read = async (url: string, headers: Record<string, string> = {}) => {
      const res = await api.handle(new Request(url, { headers }), 'claude')
      expect(res.status).toBe(200)
      expect(res.headers.get('content-type')).toBe('text/markdown; charset=utf-8')
      expect(res.headers.get('cache-control')).toBe('no-store')
      const text = await res.text()
      expect(text).not.toContain('\r')
      return text
    }
    expect(await read(route)).toBe(want)
    expect(await read(route, { authorization: 'Bearer token-of-agent' })).toBe(want)
    // No parameter changes it: the same text for every client and without one.
    for (const client of AGENT_CLIENTS) expect(await read(`${route}?client=${client}`), client).toBe(want)
    expect(await read(route, { 'x-test-actor': 'human:enrique' })).toBe(want)
    // One source: what the route answers is what the bundle carries.
    expect(want).toBe(agents.goldenRulesSkill())
  })

  it("goes into each CLI's own skills folder under the home: created, unchanged, then updated", async () => {
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-golden-'))
    try {
      const folders = {
        claude: ['.claude', 'skills', 'golden-rules'],
        codex: ['.agents', 'skills', 'golden-rules'],
        opencode: ['.config', 'opencode', 'skills', 'golden-rules'],
      }
      for (const client of AGENT_CLIENTS) {
        const target = path.join(scratch, ...folders[client], 'SKILL.md')
        expect(agents.goldenRulesSkillFile(client, scratch), client).toBe(target)
        const first = await agents.installGoldenRulesSkill(client, scratch)
        expect(Date.parse(first.at), client).not.toBeNaN()
        expect(first.files, client).toEqual([{ path: target, action: 'created' }])
        expect(fs.readFileSync(target, 'utf8'), client).toBe(agents.goldenRulesSkill())
        expect((await agents.installGoldenRulesSkill(client, scratch)).files, client).toEqual([
          { path: target, action: 'unchanged' },
        ])
        // A copy with CRLF line endings holds the same text.
        fs.writeFileSync(target, agents.goldenRulesSkill().replace(/\n/g, '\r\n'))
        expect((await agents.installGoldenRulesSkill(client, scratch)).files[0]!.action, client).toBe(
          'unchanged',
        )
        fs.writeFileSync(target, 'An older rule.\n')
        expect((await agents.installGoldenRulesSkill(client, scratch)).files, client).toEqual([
          { path: target, action: 'updated' },
        ])
        expect(fs.readFileSync(target, 'utf8'), client).toBe(agents.goldenRulesSkill())
        // Written beside and renamed over: no temporary file stays in the folder.
        expect(fs.readdirSync(path.dirname(target)), client).toEqual(['SKILL.md'])
        // The board skill's and the session skill's folders are not touched.
        expect(fs.existsSync(agents.skillDir(client, scratch)), client).toBe(false)
        expect(fs.existsSync(agents.sessionSkillFile(client, scratch)), client).toBe(false)
      }
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true })
    }
  })

  it('resolves its file from the home, a Windows home with its backslashes', () => {
    expect(agents.goldenRulesSkillFile('codex', '/home/me')).toBe(
      path.join('/home/me', '.agents', 'skills', 'golden-rules', 'SKILL.md'),
    )
    const windows = {
      claude: 'C:\\Users\\me\\.claude\\skills\\golden-rules',
      codex: 'C:\\Users\\me\\.agents\\skills\\golden-rules',
      opencode: 'C:\\Users\\me\\.config\\opencode\\skills\\golden-rules',
    }
    for (const client of AGENT_CLIENTS) {
      const got = agents.goldenRulesSkillFile(client, 'C:\\Users\\me')
      expect(path.dirname(got), client).toBe(windows[client])
      expect(path.basename(got), client).toBe('SKILL.md')
      expect(got, client).not.toMatch(/~|\$HOME/)
    }
    const homedir = vi.spyOn(os, 'homedir').mockReturnValue('/home/someone')
    try {
      expect(agents.goldenRulesSkillFile('claude')).toBe(
        path.join('/home/someone', '.claude', 'skills', 'golden-rules', 'SKILL.md'),
      )
    } finally {
      homedir.mockRestore()
    }
  })

  it('is written by the review skills install into CLAUDE_HOME, and a changed copy shows, diffs and is put back', async () => {
    const claude = process.env.CLAUDE_HOME!
    const target = path.join(claude, 'skills', 'golden-rules', 'SKILL.md')
    const entry = (r: { files: { path: string; action: string }[] }) => r.files.find((f) => f.path === target)
    homeWith()
    try {
      expect(entry(await agents.installReviewSkills())).toEqual({ path: target, action: 'created' })
      expect(fs.readFileSync(target, 'utf8').replace(/\r\n/g, '\n')).toBe(agents.goldenRulesSkill())
      expect(fs.readFileSync(target).equals(fs.readFileSync(file))).toBe(true)
      expect(entry(await agents.installReviewSkills())).toEqual({ path: target, action: 'unchanged' })
      const status = async () =>
        (await agents.reviewSkillsStatus()).global.files.find((f) => f.path === inBundle)
      expect((await status())!.status).toBe('current')

      fs.appendFileSync(target, '\n### 21. A rule of my own\n')
      expect((await status())!.status).toBe('outdated')
      const diff = await agents.reviewSkillDiff(inBundle)
      const removed = diff.hunks.flatMap((h) => h.lines.filter((l) => l.kind === 'del').map((l) => l.text))
      expect(removed).toContain('### 21. A rule of my own')
      expect(diff.hunks.flatMap((h) => h.lines).filter((l) => l.kind === 'add')).toEqual([])

      const again = await agents.installReviewSkills()
      expect(again.files.filter((f) => f.action !== 'unchanged')).toEqual([
        { path: target, action: 'updated' },
      ])
      expect((await status())!.status).toBe('current')
    } finally {
      // The home as the tests after this one find it: no .claude in it.
      homeWith()
    }
  })
})

describe('settings', () => {
  it('default to Claude Code and the global copy of the review skills, and keep what is picked', () => {
    expect(agents.getSettings()).toEqual({
      defaultAgent: 'claude',
      previewLimit: 8,
      skillsTracking: 'global',
    })
    expect(agents.updateSettings({ defaultAgent: 'codex' })).toEqual({
      defaultAgent: 'codex',
      previewLimit: 8,
      skillsTracking: 'global',
    })
    expect(agents.updateSettings({ defaultAgent: 'opencode' }).defaultAgent).toBe('opencode')
    expect(agents.updateSettings({ skillsTracking: 'repo' })).toEqual({
      defaultAgent: 'opencode',
      previewLimit: 8,
      skillsTracking: 'repo',
    })
    expect(agents.updateSettings({ skillsTracking: 'global' }).skillsTracking).toBe('global')
  })

  it('fall back to the defaults for a stored value the board does not know', async () => {
    const { db, schema } = await import('#/db')
    const store = (key: string, value: string) =>
      db
        .insert(schema.settings)
        .values({ key, value })
        .onConflictDoUpdate({ target: schema.settings.key, set: { value } })
        .run()
    store('skillsTracking', 'bogus')
    store('defaultAgent', 'bogus')
    expect(agents.getSettings()).toEqual({
      defaultAgent: 'claude',
      previewLimit: 8,
      skillsTracking: 'global',
    })
    db.delete(schema.settings).run()
    expect(agents.getSettings()).toEqual({
      defaultAgent: 'claude',
      previewLimit: 8,
      skillsTracking: 'global',
    })
  })

  it('are read by anyone, changed by the human only, one key at a time, and checked', async () => {
    const { api } = await import('./api')
    const { db, schema } = await import('#/db')
    db.delete(schema.settings).run()
    const route = 'http://localhost/api/settings'
    const send = (body: unknown, headers: Record<string, string> = {}) =>
      api.handle(
        new Request(route, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json', ...headers },
          body: JSON.stringify(body),
        }),
        'enrique',
      )
    const read = async (headers: Record<string, string> = {}) =>
      (await api.handle(new Request(route, { headers }), 'enrique')).json()

    expect(await read()).toEqual({ defaultAgent: 'claude', previewLimit: 8, skillsTracking: 'global' })
    const set = await send({ skillsTracking: 'repo' })
    expect(set.status).toBe(200)
    expect(await set.json()).toEqual({ defaultAgent: 'claude', previewLimit: 8, skillsTracking: 'repo' })
    expect(await (await send({ defaultAgent: 'codex' })).json()).toEqual({
      defaultAgent: 'codex',
      previewLimit: 8,
      skillsTracking: 'repo',
    })
    for (const bad of [{ skillsTracking: 'bogus' }, { skillsTracking: '' }, { skillsTracking: 1 }])
      await expect(send(bad), JSON.stringify(bad)).rejects.toMatchObject({ status: 400 })

    // An agent reads the choice, and cannot change it.
    const agent = { authorization: 'Bearer token-of-agent' }
    expect(await read(agent)).toEqual({ defaultAgent: 'codex', previewLimit: 8, skillsTracking: 'repo' })
    await expect(send({ skillsTracking: 'global' }, agent)).rejects.toMatchObject({
      status: 403,
      message: 'only the human changes the settings',
    })
    expect(agents.getSettings()).toEqual({ defaultAgent: 'codex', previewLimit: 8, skillsTracking: 'repo' })
    db.delete(schema.settings).run()
  })
})

describe('the default agents', () => {
  it('adds the cycle once, each with its brief and delegation notes, and keeps what the project has', async () => {
    const { addDefaultAgents, DEFAULT_AGENTS } = await import('./defaultAgents')
    const { createAgent, listAgents } = await import('./projectAgents')
    const { DEFAULT_AGENT_NAMES } = await import('#/lib/constants')
    const { db, schema } = await import('#/db')
    expect(DEFAULT_AGENTS.map((a) => a.name)).toEqual([...DEFAULT_AGENT_NAMES])

    const pid = db.insert(schema.projects).values({ name: 'Cycle' }).returning().get().id
    createAgent(pid, { name: 'Spec', instructions: 'Mine.' }, 'enrique')
    const first = addDefaultAgents(pid, 'enrique')
    expect(first.kept).toEqual(['spec'])
    expect(first.added).toEqual(DEFAULT_AGENT_NAMES.filter((n) => n !== 'spec'))
    const byName = Object.fromEntries(listAgents(pid).map((a) => [a.name, a]))
    expect(byName.Spec!.instructions).toBe('Mine.')
    // The brief is the agent file without its frontmatter.
    expect(byName.hunt!.instructions).toMatch(/^# Feature Review: Hunt Agent\n/)
    expect(byName.builder!.instructions).toMatch(/^# Builder\n/)
    for (const name of first.added) expect(byName[name]!.delegation).toMatch(/\*\*When:\*\*/)

    expect(addDefaultAgents(pid, 'enrique').added).toEqual([])
    expect(listAgents(pid)).toHaveLength(DEFAULT_AGENT_NAMES.length)
  })
})

describe('the general rules in the served skill texts', () => {
  const review = (p: string) =>
    fs.readFileSync(path.join(import.meta.dirname, 'skill', 'review', p), 'utf8').replace(/\r\n/g, '\n')
  const flat = (t: string) => t.replace(/\s+/g, ' ')
  const session = () => flat(agents.sessionSkill())
  const board = () => flat(agents.renderSkill('claude', undefined, agents.addressFor(false)))
  const ticketAgent = () => flat(review('agents/todo-review-ticket.md'))
  const todoReview = () => flat(review('skills/todo-review/SKILL.md'))
  // The step procedures moved out of the ticket agent into the workflow the board serves (`get_workflow`):
  // what a test pins about one is read from that served text (Standard, a mid ticket), not from the agent file.
  const workflow = async () => {
    const { resolveWorkflow } = await import('#/lib/workflow')
    const { renderWorkflowText } = await import('./workflow')
    return flat(
      renderWorkflowText(resolveWorkflow('standard', undefined, 'mid'), {
        source: 'project',
        projectPreset: 'standard',
      }),
    )
  }

  it('has the session skill restart the work on an answer or a comment that moved the ticket', () => {
    for (const text of [
      "relaunch that ticket's agent at once, briefed with the answer or the comment",
      'replies under the post: its plan first, then the result',
      'check for answered cards and new human comments',
      'never move a ticket the human just moved',
      "is already the human's yes",
    ])
      expect(session()).toContain(text)
    expect(todoReview()).toContain('check for answered cards and new human comments')
    expect(todoReview()).toContain('never move a ticket the human just moved')
  })

  it('keeps the non-blocking requests out of every question blocks, and ends the run last', () => {
    expect(board()).toContain(
      "are not questions you wait on: they keep the ticket where it is and work goes on, because nothing in the ticket's own work depends on the answer",
    )
    expect(ticketAgent()).toContain('is not a question you wait on: the ticket stays where it is')
    const para = ticketAgent().slice(ticketAgent().indexOf('When you do block, and whenever'))
    const order = [
      'post the ask',
      'move the ticket to `blocked` right after posting',
      '`set_ticket_summary`',
      'then end your run',
    ]
    const at = order.map((s) => para.indexOf(s))
    expect(at.every((i) => i >= 0)).toBe(true)
    expect(at).toEqual([...at].sort((x, y) => x - y))
    expect(para.indexOf('then end your run')).toBeLessThan(para.indexOf('you are relaunched briefed'))
  })

  it('makes every question block the ticket, in the session, board and ticket agent texts', () => {
    expect(session()).toContain('moves its ticket to blocked and ends its work')
    expect(board()).toContain('**Every question blocks:**')
    expect(board()).toContain('never keep working past an open question on your own guess')
    expect(board()).toContain('a plain asking post does not: move it yourself')
    expect(board()).not.toContain('If you cannot go on without the answer, also')
    expect(board()).toContain('tag that task blocked and go on')
    expect(ticketAgent()).toContain('Every question blocks:')
    expect(ticketAgent()).toContain('a plain asking post needs `update_ticket` with `status: blocked`')
    expect(ticketAgent()).toContain('never go on past an open question on your own guess')
  })

  it('has the session skill check the code and ask in one round before it writes a new ticket', () => {
    const skill = agents.sessionSkill()
    const start = skill.indexOf('## A new ticket: check, ask, then write')
    const section = flat(skill.slice(start, skill.indexOf('\n## ', start + 1)))
    expect(start).toBeGreaterThan(0)
    const steps = [
      '**Check.**',
      '**Find what is open**',
      '**Ask in one round**',
      '**Create it**',
      '**Show it**',
    ]
    const at = steps.map((s) => section.indexOf(s))
    expect(at.every((i) => i > 0)).toBe(true)
    expect(at).toEqual([...at].sort((a, b) => a - b))
    for (const text of [
      'write nothing on the board before step 4',
      'in a project without code, its files',
      'go to step 4 and ask nothing',
      'at most four questions',
      'without one, they are numbered items',
      'takes the recommended choice',
      'Never ask about libraries, frameworks, services',
    ])
      expect(section, text).toContain(text)
    // The board skill and the tool point at it, so a chat that never opened a session finds it too.
    expect(board()).toContain('**A new ticket: check, ask, then write**')
    expect(board()).toContain('/api/agent-setup/session-skill`), then `create_ticket`')
  })

  it('names the saved answers the same way where they are written and where they are read, and never asks them again', () => {
    const step = (name: string) =>
      flat(fs.readFileSync(path.join(import.meta.dirname, 'skill', 'workflow', name), 'utf8'))
    for (const text of [
      session(),
      step('spec.md'),
      step('spec2.md'),
      step('build.md'),
      step('brief.md'),
      flat(review('agents/feature-review-spec.md')),
      ticketAgent(),
      todoReview(),
    ]) {
      expect(text).toContain("The human's answers")
      expect(text).toContain('Choices the agent made')
    }
    for (const name of ['spec.md', 'spec2.md'])
      expect(step(name)).toContain('already answers is never asked again')
    for (const name of ['spec2.md', 'build.md', 'brief.md'])
      expect(step(name)).toContain("Never ask again what the ticket's **The human's answers**")
    expect(flat(review('agents/feature-review-intent.md'))).toContain(
      "**The human's words** and **The human's answers** are theirs",
    )
  })

  it('has the session skill confirm a short UI comment before delegating', () => {
    const skill = session()
    for (const text of [
      'look at what the branch does now',
      'write the concrete reading in two or three bullets',
      'ask the human ONE question to confirm it',
      "the confirmed reading and the human's own words both go into the agent's brief",
    ])
      expect(skill).toContain(text)
    const confirm = skill.indexOf('Short UI comments: confirm first')
    const quiet = skill.indexOf('Quiet about delegated work')
    expect(confirm).toBeGreaterThanOrEqual(0)
    expect(quiet).toBeGreaterThanOrEqual(0)
    expect(confirm).toBeLessThan(quiet)
  })

  it('has the confirmation of a short UI comment come before a relaunch', () => {
    const skill = session()
    expect(skill).toContain(
      'a short UI comment that also moved the ticket back to In progress does not relaunch the agent until the human has confirmed the reading',
    )
    expect(skill).toContain('A short UI comment is the exception: the human confirms the reading first')
    expect(skill).toContain('relaunch at once, briefed with the confirmed reading and their own words')
    expect(skill).toContain('except that a short UI comment still needs its reading confirmed first')
  })

  it('keeps the update_task description from limiting a question to "nothing else can go on"', () => {
    const mcp = flat(fs.readFileSync(path.join(import.meta.dirname, 'mcp.ts'), 'utf8'))
    const at = mcp.indexOf('Reword a task or a subtask, tick / untick it')
    expect(at).toBeGreaterThanOrEqual(0)
    const tool = mcp.slice(at, mcp.indexOf('${BLOCKED}', at))
    expect(tool.length).toBeGreaterThan(0)
    expect(tool).toContain('or tag it blocked on the human and clear that')
    expect(tool).toContain(
      'The tag is for one step that needs a human action that is not a question; a question to the human blocks the whole ticket right after it is posted (update_ticket to blocked, or an ask_decision card), and the work ends.',
    )
    expect(mcp).not.toContain('or ask_decision only when nothing else can go on')
    const kind = flat(fs.readFileSync(path.join(import.meta.dirname, 'kindText.ts'), 'utf8'))
    const kindAt = kind.indexOf('Reword a task or a subtask, tick / untick it')
    expect(kindAt).toBeGreaterThanOrEqual(0)
    const kindTool = kind.slice(kindAt, kind.indexOf("',", kindAt))
    expect(kindTool.length).toBeGreaterThan(0)
    expect(kindTool).toContain('or tag it blocked on the human and clear that')
    expect(kindTool).toContain(
      'The tag is for one step that needs a human action that is not a question; a question to the human blocks the whole ticket right after it is posted (update_ticket to blocked, or an ask_decision card), and the work ends.',
    )
    expect(kind).not.toContain('or ask_decision only when nothing else can go on')
  })

  it('does not count a relaunch after the human answers as a send-back', () => {
    expect(todoReview()).toContain(
      "A relaunch after the human's answer, or after a comment that moved the ticket back to In progress, is not a send-back and does not count toward that limit.",
    )
  })

  it('cleans up per ticket and per review round, by process id, in every text', async () => {
    expect(board()).toContain('Clean up what you started per ticket, not only at the close')
    expect(board().split('after each review round and at the hand-off').length - 1).toBeGreaterThanOrEqual(2)
    expect(board()).toContain('by its process id, after each review round and at the hand-off (except')
    expect(board()).toContain('by their process id after each review round and at the hand-off (except')
    expect(ticketAgent()).toContain('Clean up what you started, per round and at the hand-off.')
    expect(await workflow()).toContain('clean up after each round, not only at the hand-off')
    expect(todoReview()).toContain('Clean up what you started, per ticket.')
    expect(todoReview()).toContain('check that nothing the agent started is still running')
    expect(session()).toContain('After each agent ends, check that nothing it started is still running')
    expect(session()).toContain('not only here')
    for (const text of [board(), ticketAgent(), todoReview(), session()]) expect(text).toContain('process id')
  })

  it('starts the preview before a ticket moves to review, or says why it cannot', () => {
    const rule = 'the project has a preview setup and the change can be previewed'
    for (const text of [board(), ticketAgent(), todoReview(), session()]) expect(text).toContain(rule)
    expect(board()).toContain('Preview running, started before the move to review.')
    expect(board()).toContain('Start it before you move the ticket to `review`')
    expect(board()).toContain('say why in the summary instead')
    expect(ticketAgent()).toContain('The preview comes before the move to review, never after it')
    expect(ticketAgent()).toContain('is started before the ticket moves to review')
    expect(ticketAgent()).toContain('say why in the summary instead')
    expect(todoReview()).toContain('the preview was started before the move to review')
    expect(session()).toContain('Whoever moves a ticket to review starts its preview first')
    expect(session()).toContain('the hand-off says why')
    const mcp = flat(fs.readFileSync(path.join(import.meta.dirname, 'mcp.ts'), 'utf8'))
    expect(mcp).toContain('started before the move to review whenever the project has a preview setup')
  })

  it('keeps the ticket preview up through the per-ticket cleanup', () => {
    const keep =
      "except the ticket's preview, which stays up while it is in review and is stopped once it is merged or dropped"
    expect(board().split(keep).length - 1).toBeGreaterThanOrEqual(2)
    expect(session()).toContain(keep)
    expect(session()).toContain("(the ticket's preview stays up while it is in review)")
    expect(todoReview().split(keep).length - 1).toBeGreaterThanOrEqual(2)
    expect(ticketAgent()).toContain(keep)
  })

  it('never builds on an open question, and limits "nothing else can go on" to a human action', async () => {
    expect(ticketAgent()).not.toContain('keep going on it')
    // The spec and review steps' procedures are the workflow's now: read from `get_workflow`.
    expect(await workflow()).toContain('never building on the assumption past the open card')
    expect(await workflow()).toContain('every other point, taken as a default: the reading closest')
    expect(await workflow()).toContain('It never asks a question: a reading it had to take goes into')
    expect(flat(review('skills/feature-review/SKILL.md'))).not.toContain(
      'Continue with the assumption until the human',
    )
    expect(flat(review('skills/feature-review/SKILL.md'))).toContain(
      'Readings and decisions are not raised here.',
    )
    expect(board()).toContain(
      'A question to the human always moves the whole ticket to `blocked` right after it is posted',
    )
    expect(board()).not.toContain('only when nothing else can go on.')
    expect(ticketAgent()).toContain(
      'A question to the human is not that: it blocks the ticket right after it is posted',
    )
    expect(ticketAgent()).not.toContain('the ticket only when nothing else can go on.')
    const mcp = fs.readFileSync(path.join(import.meta.dirname, 'mcp.ts'), 'utf8')
    const instructions = flat(mcp.slice(mcp.indexOf('const INSTRUCTIONS'), mcp.indexOf('const STATUS')))
    expect(instructions).toContain(
      'A question always blocks the ticket right after you post it, and you end your work',
    )
    expect(instructions).toContain('a step that needs a human action that is not a question')
    expect(instructions).not.toContain('That is for when nothing else can go on')
  })

  it('has the session skill notice each agent ending, from the project or the client', () => {
    const skill = session()
    expect(skill).toContain('You notice every delegated agent ending without the human asking')
    expect(skill).toContain('one line to the human if it changes something for them')
    expect(skill).toContain('a relaunch if it failed')
    expect(skill).toContain("the client's own agent-finished notification")
    expect(skill).toContain("comes from the project's instructions when they give one")
    expect(skill).toContain('## One message shape')
  })

  it('keeps project-specific words out of the served texts', () => {
    const denied = [
      /VPS/i,
      /opencode run/i,
      /haiku/i,
      /systemd/i,
      /\bssh\b/i,
      /tunnel/i,
      /\/home\//,
      /ticket 9\d\d/i,
      /ticket-9\d\d/i,
    ]
    const texts = {
      session: agents.sessionSkill(),
      board: agents.renderSkill('claude', undefined, agents.addressFor(false)),
      ticketAgent: review('agents/todo-review-ticket.md'),
      todoReview: review('skills/todo-review/SKILL.md'),
      featureReview: review('skills/feature-review/SKILL.md'),
      mcpInstructions: (() => {
        const mcp = fs.readFileSync(path.join(import.meta.dirname, 'mcp.ts'), 'utf8')
        const slice = mcp.slice(mcp.indexOf('const INSTRUCTIONS'), mcp.indexOf('const STATUS'))
        expect(slice).toContain('The rhythm:')
        return slice
      })(),
    }
    for (const [name, text] of Object.entries(texts))
      for (const word of denied) expect(text, `${name}: ${word}`).not.toMatch(word)
  })
})

describe('the review skills bundle', () => {
  it('is a tar that extracts to both skills and their agents, byte for byte', async () => {
    const { execFileSync } = await import('node:child_process')
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'review-skills-'))
    const tarFile = path.join(out, 'b.tar')
    fs.writeFileSync(tarFile, agents.reviewBundle())
    execFileSync('tar', ['-xf', 'b.tar'], { cwd: out })
    const paths = agents.reviewBundlePaths()
    expect(paths).toContain('skills/feature-review/SKILL.md')
    expect(paths).toContain('skills/review-queue/build_pdf.py')
    expect(paths).toContain('skills/todo-review/SKILL.md')
    expect(paths).toContain('agents/todo-review-ticket.md')
    expect(paths.filter((p) => p.startsWith('agents/feature-review-'))).toHaveLength(8)
    const src = path.join(import.meta.dirname, 'skill', 'review')
    for (const p of paths)
      expect(fs.readFileSync(path.join(out, p)).equals(fs.readFileSync(path.join(src, p))), p).toBe(true)
  })

  it('is the same bytes whenever it is asked for, so two downloads never differ', () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))
      const first = agents.reviewBundle()
      vi.setSystemTime(new Date('2026-01-01T00:00:01.000Z'))
      expect(agents.reviewBundle().equals(first)).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })
})

// --- copies of the review bundle on disk, by path under the folder that holds `.claude` ---

const bundle = () => {
  const src = path.join(import.meta.dirname, 'skill', 'review')
  return Object.fromEntries(
    agents.reviewBundlePaths().map((p) => [`.claude/${p}`, fs.readFileSync(path.join(src, p), 'utf8')]),
  )
}
/** The bundle as served, one file of it with CRLF line endings. */
const synced = () => {
  const files = bundle()
  const checklists = '.claude/skills/feature-review/checklists.md'
  files[checklists] = files[checklists]!.replace(/\n/g, '\r\n')
  return files
}
/** As copies drift in practice: one skill edited, one as served, what came later never added, and a skill of its own. */
const drifted = () => {
  const files: Record<string, string> = { ...bundle(), '.claude/skills/x/SKILL.md': 'Not the bundle.\n' }
  files['.claude/skills/feature-review/SKILL.md'] += '\nAn older line.\n'
  delete files['.claude/skills/todo-review/SKILL.md']
  delete files['.claude/agents/todo-review-ticket.md']
  return files
}
/** Other skills and agents, none of them the bundle's. */
const unrelated = {
  '.claude/skills/add-mixpanel-event/SKILL.md': '---\nname: add-mixpanel-event\n---\n',
  '.claude/agents/mine.md': 'Mine.\n',
}
const writeFiles = (dir: string, files: Record<string, string>) => {
  for (const [p, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true })
    fs.writeFileSync(path.join(dir, p), text)
  }
}
/** Every file and folder under `dir`, with each file's bytes: to show a read left it as it was. */
const tree = (dir: string): Record<string, string> =>
  Object.fromEntries(
    fs
      .readdirSync(dir, { recursive: true, withFileTypes: true })
      .map((e) => path.join(e.parentPath, e.name))
      .sort()
      .map((f) => [f, fs.statSync(f).isFile() ? fs.readFileSync(f, 'base64') : 'folder']),
  )

/** A checkout on disk (a `.git` folder and the files given), for a repo row to point at. */
const checkout = (files: Record<string, string> = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'repo skills '))
  fs.mkdirSync(path.join(dir, '.git'))
  fs.writeFileSync(path.join(dir, '.git', 'HEAD'), 'ref: refs/heads/main\n')
  writeFiles(dir, files)
  return dir
}
/** The test's home holding exactly `files` (paths from the home, so under `.claude`); none: no `.claude`. */
const homeWith = (files?: Record<string, string>) => {
  fs.rmSync(home, { recursive: true, force: true })
  fs.mkdirSync(home)
  if (files) writeFiles(home, files)
}

describe("the review skills in each repo's .claude", () => {
  const repos: Record<string, { id: number; dir: string }> = {}
  let pid: number
  let other: number
  beforeAll(async () => {
    const { db, schema } = await import('#/db')
    pid = db.insert(schema.projects).values({ name: 'Skills' }).returning().get().id
    other = db.insert(schema.projects).values({ name: 'Skills elsewhere' }).returning().get().id
    const dirs = {
      bare: checkout(),
      unrelated: checkout(unrelated),
      synced: checkout(synced()),
      drifted: checkout(drifted()),
      gone: path.join(os.tmpdir(), 'agent-board-no-such-checkout', 'repo'),
      elsewhere: checkout(),
    }
    for (const [name, dir] of Object.entries(dirs)) {
      const projectId = name === 'elsewhere' ? other : pid
      const row = db.insert(schema.repos).values({ projectId, name, repoPath: dir }).returning().get()
      repos[name] = { id: row.id, dir }
    }
  })

  const byName = async (projectId?: number) =>
    Object.fromEntries((await agents.reviewSkillsStatus(projectId)).repos.map((r) => [r.repoName, r]))

  it('answers the bundle paths and every repo on the board, each with its project and checkout', async () => {
    const { db, schema } = await import('#/db')
    const status = await agents.reviewSkillsStatus()
    expect(status.files).toEqual(agents.reviewBundlePaths())
    const ids = (list: { id: number }[]) => list.map((r) => r.id).sort((a, b) => a - b)
    expect(ids(status.repos.map((r) => ({ id: r.repoId })))).toEqual(
      ids(db.select().from(schema.repos).all()),
    )
    const drifted = status.repos.find((r) => r.repoId === repos.drifted!.id)!
    expect(Object.keys(drifted).sort()).toEqual(
      ['files', 'projectId', 'projectName', 'repoId', 'repoName', 'repoPath', 'status'].sort(),
    )
    expect(drifted).toMatchObject({
      repoName: 'drifted',
      projectId: pid,
      projectName: 'Skills',
      repoPath: repos.drifted!.dir,
    })
    expect(drifted.files.map((f) => f.path)).toEqual(status.files)
  })

  it("keeps to one project's repos when asked, and a project that does not exist is not found", async () => {
    const status = await agents.reviewSkillsStatus(other)
    expect(status.files).toEqual(agents.reviewBundlePaths())
    expect(status.repos.map((r) => r.repoName)).toEqual(['elsewhere'])
    expect(Object.keys(await byName(pid)).sort()).toEqual(['bare', 'drifted', 'gone', 'synced', 'unrelated'])
    await expect(agents.reviewSkillsStatus(999_999)).rejects.toMatchObject({ status: 404 })
  })

  it('calls a repo with no bundle file none, also when its .claude has other skills', async () => {
    const all = await byName()
    for (const name of ['bare', 'unrelated']) {
      expect(all[name]!.status, name).toBe('none')
      expect(all[name]!.files).toHaveLength(agents.reviewBundlePaths().length)
      expect(
        all[name]!.files.every((f) => f.status === 'missing'),
        name,
      ).toBe(true)
    }
  })

  it('calls a full copy current, line endings aside', async () => {
    const synced = (await byName()).synced!
    expect(synced.status).toBe('current')
    expect(synced.files.every((f) => f.status === 'current')).toBe(true)
    const checklists = path.join(repos.synced!.dir, '.claude', 'skills', 'feature-review', 'checklists.md')
    expect(fs.readFileSync(checklists, 'utf8')).toContain('\r\n')
  })

  it('calls a drifted copy outdated, file by file', async () => {
    const drifted = (await byName()).drifted!
    expect(drifted.status).toBe('outdated')
    const files = Object.fromEntries(drifted.files.map((f) => [f.path, f.status]))
    expect(files['skills/feature-review/SKILL.md']).toBe('outdated')
    expect(files['skills/todo-review/SKILL.md']).toBe('missing')
    expect(files['agents/todo-review-ticket.md']).toBe('missing')
    expect(files['skills/review-queue/SKILL.md']).toBe('current')
    expect(files['skills/review-queue/build_pdf.py']).toBe('current')
    expect(drifted.files.filter((f) => f.status !== 'current').map((f) => f.path)).toEqual([
      'agents/todo-review-ticket.md',
      'skills/feature-review/SKILL.md',
      'skills/todo-review/SKILL.md',
    ])
  })

  it('calls a checkout that is gone unreachable, and still answers for the rest', async () => {
    const all = await byName()
    expect(all.gone).toMatchObject({ status: 'unreachable', files: [] })
    expect(all.synced!.status).toBe('current')
    expect(all.drifted!.status).toBe('outdated')
    // A file where the checkout should be is no checkout either.
    const { db, schema } = await import('#/db')
    const file = path.join(checkout(), 'a-file')
    fs.writeFileSync(file, 'x')
    const row = db
      .insert(schema.repos)
      .values({ projectId: other, name: 'file', repoPath: file })
      .returning()
      .get()
    const status = await agents.reviewSkillsStatus(other)
    expect(status.repos.find((r) => r.repoId === row.id)).toMatchObject({ status: 'unreachable', files: [] })
    db.delete(schema.repos).where(eq(schema.repos.id, row.id)).run()
  })

  it('only reads: every checkout is left as it was, and no .claude appears', async () => {
    const dirs = Object.values(repos)
      .map((r) => r.dir)
      .filter((d) => fs.existsSync(d))
    const before = dirs.map(tree)
    await agents.reviewSkillsStatus()
    await agents.reviewSkillsStatus(pid)
    expect(dirs.map(tree)).toEqual(before)
    expect(fs.existsSync(path.join(repos.bare!.dir, '.claude'))).toBe(false)
    expect(fs.existsSync(repos.gone!.dir)).toBe(false)
  })

  it('is served to the human and to agents alike, never cached, and per project with ?projectId', async () => {
    const { api } = await import('./api')
    const route = 'http://localhost/api/agent-setup/review-skills/status'
    for (const headers of [{}, { authorization: 'Bearer token-of-agent' }] as Record<string, string>[]) {
      const res = await api.handle(new Request(route, { headers }), 'claude')
      expect(res.status).toBe(200)
      expect(res.headers.get('cache-control')).toBe('no-store')
      const body = (await res.json()) as ReviewSkillsStatus
      expect(body.files).toEqual(agents.reviewBundlePaths())
      expect(body.repos.find((r) => r.repoName === 'drifted')!.status).toBe('outdated')
      // The user-wide copy comes with it (none yet: the test's own home has no .claude).
      expect(body.global).toMatchObject({ path: process.env.CLAUDE_HOME, status: 'none' })
    }
    const one = (await (
      await api.handle(new Request(`${route}?projectId=${other}`), 'enrique')
    ).json()) as ReviewSkillsStatus
    expect(one.repos.map((r) => r.repoName)).toEqual(['elsewhere'])
    expect(one.global).toEqual((await agents.reviewSkillsStatus()).global)
    await expect(api.handle(new Request(`${route}?projectId=999999`), 'enrique')).rejects.toMatchObject({
      status: 404,
    })
    await expect(api.handle(new Request(`${route}?projectId=nope`), 'enrique')).rejects.toMatchObject({
      status: 400,
    })
  })
})

describe('the review skills in ~/.claude', () => {
  const claude = process.env.CLAUDE_HOME!
  const global = async () => (await agents.reviewSkillsStatus()).global

  it('answers the configured folder beside the repos, file by file, the same for one project', async () => {
    homeWith(drifted())
    const status = await agents.reviewSkillsStatus()
    expect(Object.keys(status).sort()).toEqual(['files', 'global', 'repos'])
    expect(Object.keys(status.global).sort()).toEqual(['files', 'installTo', 'path', 'status'])
    expect(status.global.path).toBe(claude)
    expect(path.isAbsolute(status.global.path)).toBe(true)
    expect(status.global.files.map((f) => f.path)).toEqual(status.files)
    const { listProjects } = await import('./projects')
    for (const p of listProjects())
      expect((await agents.reviewSkillsStatus(p.id)).global).toEqual(status.global)
  })

  it('calls no .claude at all none, and one with other skills only', async () => {
    for (const files of [undefined, {}, unrelated]) {
      homeWith(files)
      const g = await global()
      expect(g.status, JSON.stringify(files)).toBe('none')
      expect(g.files).toHaveLength(agents.reviewBundlePaths().length)
      expect(g.files.every((f) => f.status === 'missing')).toBe(true)
    }
  })

  it('calls a full copy current, line endings aside', async () => {
    homeWith(synced())
    const g = await global()
    expect(g.status).toBe('current')
    expect(g.files.every((f) => f.status === 'current')).toBe(true)
    expect(fs.readFileSync(path.join(claude, 'skills', 'feature-review', 'checklists.md'), 'utf8')).toContain(
      '\r\n',
    )
  })

  it('calls a drifted copy outdated, file by file, and leaves its own skills out', async () => {
    homeWith(drifted())
    const g = await global()
    expect(g.status).toBe('outdated')
    expect(g.files.filter((f) => f.status !== 'current')).toEqual([
      { path: 'agents/todo-review-ticket.md', status: 'missing' },
      { path: 'skills/feature-review/SKILL.md', status: 'outdated' },
      { path: 'skills/todo-review/SKILL.md', status: 'missing' },
    ])
    expect(g.files.some((f) => f.path.startsWith('skills/x/'))).toBe(false)
  })

  it('calls a .claude that is not a folder unreachable, and still answers for the repos', async () => {
    homeWith({ '.claude': 'not a folder\n' })
    const status = await agents.reviewSkillsStatus()
    expect(status.global).toEqual({ path: claude, installTo: claude, status: 'unreachable', files: [] })
    expect(status.repos.find((r) => r.repoName === 'drifted')!.status).toBe('outdated')
  })

  it('says the install line goes to the folder CLAUDE_HOME names, unless that is ~/.claude', async () => {
    // The test's CLAUDE_HOME is not the ~/.claude of the user it runs as: the line installs into it.
    for (const files of [undefined, drifted(), { '.claude': 'not a folder\n' }]) {
      homeWith(files)
      expect((await global()).installTo, JSON.stringify(files)).toBe(claude)
    }
    homeWith(drifted())
    const { api } = await import('./api')
    const res = await api.handle(
      new Request('http://localhost/api/agent-setup/review-skills/status'),
      'enrique',
    )
    expect(((await res.json()) as ReviewSkillsStatus).global.installTo).toBe(claude)

    // The same folder as the home of the user the board runs as: the line says ~/.claude, as it always has.
    const homedir = vi.spyOn(os, 'homedir')
    try {
      for (const at of process.platform === 'win32' ? [home, home.toUpperCase()] : [home]) {
        homedir.mockReturnValue(at)
        expect(await global(), at).toMatchObject({ path: claude, installTo: null, status: 'outdated' })
      }
    } finally {
      homedir.mockRestore()
    }
    expect((await global()).installTo).toBe(claude)
  })

  it('only reads: the home is left as it was, and no .claude appears', async () => {
    for (const files of [undefined, drifted()]) {
      homeWith(files)
      const before = tree(home)
      await agents.reviewSkillsStatus()
      expect(tree(home)).toEqual(before)
    }
    homeWith()
    await agents.reviewSkillsStatus()
    expect(fs.existsSync(claude)).toBe(false)
  })
})

describe('one review skills file as installed, against the copy served', () => {
  const claude = process.env.CLAUDE_HOME!
  const feature = 'skills/feature-review/SKILL.md'
  const served = (p: string) => bundle()[`.claude/${p}`]!
  const changes = (d: SkillFileDiff) => d.hunks.flatMap((h) => h.lines).filter((l) => l.kind !== 'context')
  const texts = (d: SkillFileDiff, kind: 'add' | 'del') =>
    d.hunks.flatMap((h) => h.lines.filter((l) => l.kind === kind).map((l) => l.text))

  let repo: { id: number; dir: string }
  let gone: number
  // The status of the user-wide copy and of this describe's own repos only: the others are not read.
  let projectId: number
  const status = () => agents.reviewSkillsStatus(projectId)
  beforeAll(async () => {
    const { db, schema } = await import('#/db')
    projectId = db.insert(schema.projects).values({ name: 'Diffs' }).returning().get().id
    const dir = checkout(drifted())
    const row = (name: string, repoPath: string) =>
      db.insert(schema.repos).values({ projectId, name, repoPath }).returning().get().id
    repo = { id: row('diffed', dir), dir }
    gone = row('gone for good', path.join(os.tmpdir(), 'agent-board-no-such-checkout', 'diffed'))
  })

  it('shows the installed copy as the old side and the served one as the new: an extra line is removed', async () => {
    homeWith(drifted())
    const d = await agents.reviewSkillDiff(feature)
    const installed = path.join(claude, 'skills', 'feature-review', 'SKILL.md')
    expect(d).toMatchObject({ path: feature, status: 'outdated', installed, unreadable: null })
    expect(d.header).toEqual([
      `--- a/${installed.replace(/^\/+/, '')}`,
      `+++ b/${feature} (served by the board)`,
    ])
    expect(texts(d, 'del')).toEqual(['', 'An older line.'])
    expect(texts(d, 'add')).toEqual([])
    // One hunk at the end of the file, with three lines of context: not the whole file.
    const lines = served(feature).split('\n').length - 1
    expect(d.hunks).toHaveLength(1)
    expect(d.hunks[0]).toMatchObject({ oldStart: lines - 2, oldLines: 5, newStart: lines - 2, newLines: 3 })
    expect(d.hunks[0]!.header).toBe(`@@ -${lines - 2},5 +${lines - 2},3 @@`)
    expect(d.hunks[0]!.lines.map((l) => l.kind)).toEqual(['context', 'context', 'context', 'del', 'del'])
  })

  it('shows a missing file as all added, from /dev/null', async () => {
    homeWith(drifted())
    for (const p of ['skills/todo-review/SKILL.md', 'agents/todo-review-ticket.md']) {
      const d = await agents.reviewSkillDiff(p)
      expect(d.status, p).toBe('missing')
      expect(d.header[0]).toBe('--- /dev/null')
      expect(d.unreadable).toBeNull()
      const count = served(p).replace(/\r\n/g, '\n').split('\n').length - 1
      expect(d.hunks.map((h) => h.header)).toEqual([`@@ -0,0 +1,${count} @@`])
      expect(texts(d, 'add')).toHaveLength(count)
      expect(texts(d, 'del')).toEqual([])
    }
    // No .claude at all: the same.
    homeWith()
    expect((await agents.reviewSkillDiff(feature)).status).toBe('missing')
  })

  it('leaves line endings out: a CRLF copy is current with no hunks, an edit in one is one line each way', async () => {
    homeWith(synced())
    const same = await agents.reviewSkillDiff('skills/feature-review/checklists.md')
    expect(same).toMatchObject({ status: 'current', hunks: [] })

    const crlf = served(feature).replace(/\n/g, '\r\n')
    const target = crlf.split('\r\n').find((l) => l.trim().length > 20)!
    writeFiles(home, { [`.claude/${feature}`]: crlf.replace(target, `${target} (edited)`) })
    const d = await agents.reviewSkillDiff(feature)
    expect(d.status).toBe('outdated')
    expect(changes(d).map((l) => [l.kind, l.text])).toEqual([
      ['del', `${target} (edited)`],
      ['add', target],
    ])
    for (const l of d.hunks.flatMap((h) => h.lines)) expect(l.text).not.toContain('\r')
  })

  it('agrees with the status: what it calls outdated always has a change to show', async () => {
    const text = served(feature)
    const firstLine = text.split('\n')[0]!
    const cases: [string, string][] = [
      ['one edited line', text.replace(firstLine, `${firstLine} edited`)],
      ['one line more', `${text}One more.\n`],
      ['no newline at the end', text.trimEnd()],
    ]
    for (const [name, installed] of cases) {
      homeWith({ ...bundle(), [`.claude/${feature}`]: installed })
      const listed = (await status()).global.files.find((f) => f.path === feature)!
      const d = await agents.reviewSkillDiff(feature)
      expect(listed.status, name).toBe('outdated')
      expect(d.status, name).toBe('outdated')
      expect(changes(d).length, name).toBeGreaterThan(0)
    }

    // Every bundle path, in the user-wide copy and in a repo's, gets the status the status gives it.
    homeWith(drifted())
    const read = await status()
    const copies: [{ path: string; status: string }[], number | undefined][] = [
      [read.global.files, undefined],
      [read.repos.find((r) => r.repoId === repo.id)!.files, repo.id],
    ]
    for (const [files, repoId] of copies) {
      expect(files).toHaveLength(agents.reviewBundlePaths().length)
      for (const f of files) {
        const d = await agents.reviewSkillDiff(f.path, repoId)
        expect(d.status, `${repoId} ${f.path}`).toBe(f.status)
        expect(d.hunks.length > 0, `${repoId} ${f.path}`).toBe(f.status !== 'current')
      }
    }
  })

  it('says so when the installed copy cannot be read as text, and calls it outdated as the status does', async () => {
    const checklists = 'skills/feature-review/checklists.md'
    const files = drifted()
    delete files[`.claude/${checklists}`]
    homeWith(files)
    fs.mkdirSync(path.join(claude, ...checklists.split('/')))
    const listed = (await status()).global.files.find((f) => f.path === checklists)!
    expect(listed.status).toBe('outdated')

    const { api } = await import('./api')
    const route = `http://localhost/api/agent-setup/review-skills/diff?path=${encodeURIComponent(checklists)}`
    const res = await api.handle(new Request(route), 'enrique')
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({
      path: checklists,
      status: 'outdated',
      unreadable: 'a folder is in its place',
      hunks: [],
    })
  })

  it('reads in the repo given, from its own .claude, and not in one the board does not have', async () => {
    homeWith()
    const d = await agents.reviewSkillDiff(feature, repo.id)
    expect(d.installed).toBe(path.join(repo.dir, '.claude', 'skills', 'feature-review', 'SKILL.md'))
    expect(d.status).toBe('outdated')
    expect(texts(d, 'del')).toEqual(['', 'An older line.'])
    expect((await agents.reviewSkillDiff('skills/todo-review/SKILL.md', repo.id)).status).toBe('missing')
    await expect(agents.reviewSkillDiff(feature, 999_999)).rejects.toMatchObject({ status: 404 })
    // A checkout that is gone is a refusal, not a failure.
    await expect(agents.reviewSkillDiff(feature, gone)).rejects.toMatchObject({ status: 409 })
    // A .claude that is not a folder, in the home: the same.
    homeWith({ '.claude': 'not a folder\n' })
    await expect(agents.reviewSkillDiff(feature)).rejects.toMatchObject({ status: 409 })
  })

  it('is served to the human and to agents alike, never cached, per repo with ?repoId', async () => {
    homeWith(drifted())
    const { api } = await import('./api')
    const route = `http://localhost/api/agent-setup/review-skills/diff?path=${encodeURIComponent(feature)}`
    const read = async (url: string) =>
      (await (await api.handle(new Request(url), 'enrique')).json()) as SkillFileDiff
    for (const headers of [{}, { authorization: 'Bearer token-of-agent' }] as Record<string, string>[]) {
      const res = await api.handle(new Request(route, { headers }), 'claude')
      expect(res.status).toBe(200)
      expect(res.headers.get('cache-control')).toBe('no-store')
      expect(((await res.json()) as SkillFileDiff).installed.startsWith(claude)).toBe(true)
    }
    expect(
      (await read(`${route}&repoId=${repo.id}`)).installed.startsWith(path.join(repo.dir, '.claude')),
    ).toBe(true)
    // There is no way to name a folder: anything else in the query is left alone.
    expect((await read(`${route}&dir=${encodeURIComponent(repo.dir)}`)).installed.startsWith(claude)).toBe(
      true,
    )
    const bad: [string, number][] = [
      ['repoId=999999', 404],
      ['repoId=nope', 400],
      ['repoId=', 400],
      ['repoId=-1', 400],
    ]
    for (const [query, status] of bad)
      await expect(api.handle(new Request(`${route}&${query}`), 'enrique'), query).rejects.toMatchObject({
        status,
      })
  })

  it('refuses any path that is not one of the bundle, before reading anything, and never writes', async () => {
    const { api } = await import('./api')
    const sentinel = 'SENTINEL settings, never to be read'
    homeWith({ ...drifted(), '.claude/settings.json': sentinel })
    const before = { home: tree(home), repo: tree(repo.dir) }
    const route = 'http://localhost/api/agent-setup/review-skills/diff'
    const refused = [
      '../../etc/passwd',
      '../settings.json',
      'settings.json',
      'skills/x/SKILL.md',
      'skills/feature-review/../../settings.json',
      './skills/feature-review/SKILL.md',
      '/etc/passwd',
      'C:\\Windows\\win.ini',
      path.join(claude, 'settings.json'),
      'skills\\feature-review\\SKILL.md',
      'skills/feature-review/SKILL.md/',
      '.',
      ' ',
    ]
    const queries = [
      ...refused.flatMap((p) => [
        `path=${encodeURIComponent(p)}`,
        `path=${encodeURIComponent(p)}&repoId=${repo.id}`,
      ]),
      'path=..%2F..%2Fsettings.json',
      'path=..%252F..%252Fsettings.json',
      'path=',
      '',
    ]
    for (const query of queries) {
      const refusal = await api.handle(new Request(`${route}?${query}`), 'enrique').then(
        (res) => ({ status: res.status, message: 'answered' }),
        (err: { status: number; message: string }) => err,
      )
      expect([400, 404], query).toContain(refusal.status)
      expect(refusal.message, query).not.toContain('SENTINEL')
    }
    // Every bundle path as well, in the home and in the checkout: both left as they were.
    for (const p of agents.reviewBundlePaths()) {
      for (const repoId of [undefined, repo.id]) {
        const res = await api.handle(
          new Request(`${route}?path=${encodeURIComponent(p)}${repoId ? `&repoId=${repoId}` : ''}`),
          'enrique',
        )
        expect(res.status, p).toBe(200)
        expect(await res.text()).not.toContain('SENTINEL')
      }
    }
    expect({ home: tree(home), repo: tree(repo.dir) }).toEqual(before)

    // No .claude: none appears.
    homeWith()
    for (const p of agents.reviewBundlePaths()) await agents.reviewSkillDiff(p)
    expect(fs.existsSync(claude)).toBe(false)
  })
})

describe('installing the skills on this machine', () => {
  const claude = process.env.CLAUDE_HOME!

  it('resolves each CLI folder from the home, never from the ~ the page shows', () => {
    const homes: [string, Record<string, string>][] = [
      [
        '/home/me',
        {
          claude: '/home/me/.claude/skills/board',
          codex: '/home/me/.agents/skills/board',
          opencode: '/home/me/.config/opencode/skills/board',
        },
      ],
      [
        'C:\\Users\\me',
        {
          claude: 'C:\\Users\\me\\.claude\\skills\\board',
          codex: 'C:\\Users\\me\\.agents\\skills\\board',
          opencode: 'C:\\Users\\me\\.config\\opencode\\skills\\board',
        },
      ],
    ]
    const homedir = vi.spyOn(os, 'homedir')
    try {
      for (const [inHome, expected] of homes) {
        homedir.mockReturnValue(inHome)
        for (const client of AGENT_CLIENTS) {
          expect(agents.skillDir(client), `${inHome} ${client}`).toBe(expected[client])
          expect(agents.skillDir(client), client).not.toMatch(/~|\$HOME/)
        }
      }
    } finally {
      homedir.mockRestore()
    }
  })

  it('keeps OpenCode skills under XDG_CONFIG_HOME when it is set, beside its opencode.json', () => {
    const home = '/home/me'
    const xdg = process.env.XDG_CONFIG_HOME
    const dirOf = (file: string) => path.dirname(file)
    try {
      process.env.XDG_CONFIG_HOME = path.resolve('/srv/cfg/xdg')
      const base = path.resolve('/srv/cfg/xdg', 'opencode', 'skills')
      expect(agents.skillDir('opencode', home)).toBe(path.join(base, 'board'))
      expect(dirOf(agents.sessionSkillFile('opencode', home))).toBe(path.join(base, 'session'))
      expect(dirOf(agents.goldenRulesSkillFile('opencode', home))).toBe(path.join(base, 'golden-rules'))
      // The other CLIs keep their folders under the home folder.
      expect(agents.skillDir('claude', home)).toBe(path.join(home, '.claude', 'skills', 'board'))
      expect(agents.skillDir('codex', home)).toBe(path.join(home, '.agents', 'skills', 'board'))
      // Blank is not set.
      process.env.XDG_CONFIG_HOME = '  '
      expect(agents.skillDir('opencode', home)).toBe(
        path.join(home, '.config', 'opencode', 'skills', 'board'),
      )
    } finally {
      if (xdg === undefined) delete process.env.XDG_CONFIG_HOME
      else process.env.XDG_CONFIG_HOME = xdg
    }
  })

  it('writes the board skill under the home: created, unchanged, then updated for that file', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-install-'))
    const homedir = vi.spyOn(os, 'homedir').mockReturnValue(home)
    try {
      const file = path.join(home, '.claude', 'skills', 'board', 'SKILL.md')
      const first = await agents.installSkill('claude', undefined, undefined, agents.addressFor(false))
      expect(Date.parse(first.at)).not.toBeNaN()
      expect(first.files).toEqual([{ path: file, action: 'created' }])
      expect(fs.readFileSync(file, 'utf8')).toBe(
        agents.renderSkill('claude', undefined, agents.addressFor(false)),
      )
      expect(
        (await agents.installSkill('claude', undefined, undefined, agents.addressFor(false))).files,
      ).toEqual([{ path: file, action: 'unchanged' }])
      fs.writeFileSync(file, 'An older line.\n')
      expect(
        (await agents.installSkill('claude', undefined, undefined, agents.addressFor(false))).files,
      ).toEqual([{ path: file, action: 'updated' }])
      expect(fs.readFileSync(file, 'utf8')).toBe(
        agents.renderSkill('claude', undefined, agents.addressFor(false)),
      )
      // Written beside and renamed over: no temporary file stays in the folder.
      expect(fs.readdirSync(path.dirname(file))).toEqual(['SKILL.md'])
    } finally {
      homedir.mockRestore()
      fs.rmSync(home, { recursive: true, force: true })
    }
  })

  it('writes every review bundle file into CLAUDE_HOME as the tar holds it, and only edits as updated', async () => {
    homeWith()
    const first = await agents.installReviewSkills()
    const paths = agents.reviewBundlePaths()
    expect(first.files.map((f) => f.path)).toEqual(paths.map((p) => path.join(claude, ...p.split('/'))))
    expect(first.files.every((f) => f.action === 'created')).toBe(true)
    // The tar's own bytes, extracted beside it.
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-served-'))
    fs.writeFileSync(path.join(out, 'b.tar'), agents.reviewBundle())
    execFileSync('tar', ['-xf', 'b.tar'], { cwd: out })
    for (const p of paths)
      expect(
        fs.readFileSync(path.join(claude, ...p.split('/'))).equals(fs.readFileSync(path.join(out, p))),
        p,
      ).toBe(true)
    expect((await agents.reviewSkillsStatus()).global.status).toBe('current')
    // A second run finds every file as served; one edit brings only that file back.
    expect((await agents.installReviewSkills()).files.every((f) => f.action === 'unchanged')).toBe(true)
    fs.appendFileSync(path.join(claude, 'skills', 'feature-review', 'SKILL.md'), '\nAn older line.\n')
    const again = await agents.installReviewSkills()
    expect(again.files.filter((f) => f.action !== 'unchanged')).toEqual([
      { path: path.join(claude, 'skills', 'feature-review', 'SKILL.md'), action: 'updated' },
    ])
    expect((await agents.reviewSkillsStatus()).global.status).toBe('current')
    expect(fs.readdirSync(path.join(claude, 'skills', 'feature-review')).sort()).toEqual([
      'SKILL.md',
      'checklists.md',
      'report-template.md',
      'summary-template.md',
    ])
  })

  it('names the file it could not write, and leaves the copy there as it was', async () => {
    homeWith()
    await agents.installReviewSkills()
    const target = path.join(claude, 'skills', 'todo-review', 'SKILL.md')
    const kept = path.join(claude, 'skills', 'feature-review', 'SKILL.md')
    const bytes = fs.readFileSync(kept)
    fs.rmSync(target)
    fs.mkdirSync(target)
    await expect(agents.installReviewSkills()).rejects.toMatchObject({
      status: 500,
      message: expect.stringContaining(target),
    })
    expect(fs.readFileSync(kept).equals(bytes)).toBe(true)
    expect(fs.statSync(target).isDirectory()).toBe(true)
    // Nothing half written is left behind.
    expect(fs.readdirSync(path.dirname(target)).filter((f) => f.endsWith('.tmp'))).toEqual([])
  })

  it('the merged install writes the board skill, the session skill and every review bundle file, in that order', async () => {
    homeWith()
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-merged-'))
    const homedir = vi.spyOn(os, 'homedir').mockReturnValue(home)
    try {
      const { files } = await agents.installAllSkills('claude', undefined, agents.addressFor(false))
      const board = path.join(home, '.claude', 'skills', 'board', 'SKILL.md')
      const session = path.join(home, '.claude', 'skills', 'session', 'SKILL.md')
      const review = agents.reviewBundlePaths().map((p) => path.join(claude, ...p.split('/')))
      expect(files.map((f) => f.path)).toEqual([board, session, ...review])
      expect(files.every((f) => f.action === 'created')).toBe(true)
      expect(fs.readFileSync(board, 'utf8')).toBe(
        agents.renderSkill('claude', undefined, agents.addressFor(false)),
      )
      expect(fs.readFileSync(session, 'utf8')).toBe(agents.sessionSkill())
      expect((await agents.reviewSkillsStatus()).global.status).toBe('current')
      expect(
        (await agents.installAllSkills('claude', undefined, agents.addressFor(false))).files.every(
          (f) => f.action === 'unchanged',
        ),
      ).toBe(true)
    } finally {
      homedir.mockRestore()
      fs.rmSync(home, { recursive: true, force: true })
    }
  })

  it('installs for each CLI where that CLI reads its skills: Codex and OpenCode in their own folders', async () => {
    homeWith()
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-per-cli-'))
    const homedir = vi.spyOn(os, 'homedir').mockReturnValue(home)
    try {
      // Nothing is installed for a CLI until its own install runs.
      expect(await agents.boardSkillInstalled('codex', home, agents.addressFor(false))).toBe(false)
      expect(await agents.boardSkillInstalled('opencode', home, agents.addressFor(false))).toBe(false)

      const codex = await agents.installAllSkills('codex', home, agents.addressFor(false))
      const codexSkills = path.join(home, '.agents', 'skills')
      const reviewSkills = agents.reviewBundlePaths().filter((p) => p.startsWith('skills/'))
      expect(codex.files.map((f) => f.path)).toEqual([
        path.join(codexSkills, 'board', 'SKILL.md'),
        path.join(codexSkills, 'session', 'SKILL.md'),
        ...agents.reviewBundlePaths().map((p) => path.join(claude, ...p.split('/'))),
        ...reviewSkills.map((p) => path.join(codexSkills, ...p.split('/').slice(1))),
      ])
      expect(fs.readFileSync(path.join(codexSkills, 'board', 'SKILL.md'), 'utf8')).toBe(
        agents.renderSkill('codex', undefined, agents.addressFor(false)),
      )
      expect(await agents.boardSkillInstalled('codex', home, agents.addressFor(false))).toBe(true)
      expect(await agents.boardSkillInstalled('claude', home, agents.addressFor(false))).toBe(false)

      const opencode = await agents.installAllSkills('opencode', home, agents.addressFor(false))
      const openSkills = path.join(home, '.config', 'opencode', 'skills')
      expect(opencode.files.map((f) => f.path)).toEqual([
        path.join(openSkills, 'board', 'SKILL.md'),
        path.join(openSkills, 'session', 'SKILL.md'),
        // OpenCode reads ~/.claude/skills itself: the review bundle stays where it is.
        ...agents.reviewBundlePaths().map((p) => path.join(claude, ...p.split('/'))),
      ])
      expect(await agents.boardSkillInstalled('opencode', home, agents.addressFor(false))).toBe(true)

      // A second run changes nothing for either CLI.
      expect(
        (await agents.installAllSkills('codex', home, agents.addressFor(false))).files.every(
          (f) => f.action === 'unchanged',
        ),
      ).toBe(true)
      expect(
        (await agents.installAllSkills('opencode', home, agents.addressFor(false))).files.every(
          (f) => f.action === 'unchanged',
        ),
      ).toBe(true)
    } finally {
      homedir.mockRestore()
      fs.rmSync(home, { recursive: true, force: true })
    }
  })

  it('spawns no shell or child process on the way', () => {
    const source = fs.readFileSync(path.join(import.meta.dirname, 'agents.ts'), 'utf8')
    expect(source).not.toMatch(/child_process|execFile|execSync|spawn/)
  })
})
