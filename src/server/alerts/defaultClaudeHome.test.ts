import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type { AlertActionContext, AlertCandidate, AlertContext, AlertType } from './registry'
import type { SetupEdges } from './setup'

// The default layout: CLAUDE_HOME is `.claude` of the home the board runs as, so Claude Code's own golden
// rules file (`~/.claude/skills/golden-rules/SKILL.md`) and the review skills' copy are one file.
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-default-home-')))
const home = path.join(tmp, 'home')
process.env.DATA_DIR = path.join(tmp, 'data')
process.env.CLAUDE_HOME = path.join(home, '.claude')
process.env.BOARD_ENV = 'test'
// OpenCode's folders follow XDG_CONFIG_HOME: the tests write under the home they set, never the machine's.
delete process.env.XDG_CONFIG_HOME

const IN_BUNDLE = 'skills/golden-rules/SKILL.md'
const shared = path.join(home, '.claude', ...IN_BUNDLE.split('/'))
// A second home whose `.claude` is a link to the first one's: one folder with two names.
const linkedHome = path.join(tmp, 'linked-home')
/** The home the board runs as, for the alerts. */
let boardHome = home

let setup: typeof import('./setup')
let agents: typeof import('../agents')
let projects: typeof import('../projects')
let schema: typeof import('#/db').schema
let db: typeof import('#/db').db

beforeAll(async () => {
  setup = await import('./setup')
  agents = await import('../agents')
  projects = await import('../projects')
  ;({ db, schema } = await import('#/db'))
}, 60_000)

beforeEach(() => {
  fs.rmSync(linkedHome, { recursive: true, force: true })
  fs.rmSync(home, { recursive: true, force: true })
  boardHome = home
})

const edges = (): SetupEdges => ({ ...setup.realEdges, home: () => boardHome })
const ctxOf = (projectId: number | null): AlertContext => ({
  projectId,
  now: () => Date.now(),
  projects: { list: () => projects.listProjects(), get: (id) => projects.getProject(id) },
})
const typeOf = (name: string) => setup.setupAlertTypes(edges()).find((t) => t.type === name) as AlertType
const check = async (name: string, projectId: number | null = null) =>
  (await typeOf(name).check(ctxOf(projectId))) as AlertCandidate[]
const update = () => {
  const ctx: AlertActionContext = {
    ...ctxOf(null),
    alert: { id: 1, type: 't', subject: '', projectId: null, data: {} },
  }
  return typeOf('skills-outdated').actions!.update!(ctx)
}
const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}
/** Every file under `dir`, as paths from it. */
const filesUnder = (dir: string) =>
  fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join('/'))
    .sort()

let count = 0
function projectWithRepo() {
  const projectId = projects.createProject({ name: `default home ${++count}` }, 'human').id
  const repoPath = path.join(tmp, `repo-${count}`)
  fs.mkdirSync(repoPath, { recursive: true })
  db.insert(schema.repos).values({ projectId, name: 'web', repoPath, baseBranch: 'main' }).run()
  return { projectId, repoPath }
}

describe('the golden rules skill alone in the default ~/.claude', () => {
  it('is the file the review skills would write there', () => {
    expect(agents.goldenRulesSkillFile('claude', home)).toBe(shared)
  })

  it('is not the review skills installed: status none, no alert, nothing for Update to write', async () => {
    expect((await agents.reviewSkillsStatus()).global.status).toBe('none')
    await agents.installGoldenRulesSkill('claude', home)
    expect(filesUnder(path.join(home, '.claude'))).toEqual([IN_BUNDLE])

    const status = (await agents.reviewSkillsStatus()).global
    expect(status.status).toBe('none')
    expect(status.files.find((f) => f.path === IN_BUNDLE)?.status).toBe('current')
    expect(await check('skills-outdated')).toEqual([])
    expect(await update()).toMatchObject({ message: 'Already up to date' })
    expect(filesUnder(path.join(home, '.claude'))).toEqual([IN_BUNDLE])
  })

  it('when it differs from what the board serves, is named as the golden rules skill, and Update writes it alone', async () => {
    write(shared, '# old golden rules\n')
    expect((await agents.reviewSkillsStatus()).global.status).toBe('none')
    const [alert, ...others] = await check('skills-outdated')
    expect(others).toEqual([])
    expect(alert!.details).toEqual([`Golden rules skill for Claude Code: ${shared}`])
    expect(await update()).toMatchObject({ message: 'Updated: Golden rules skill for Claude Code' })
    expect(fs.readFileSync(shared, 'utf8')).toBe(agents.goldenRulesSkill())
    expect(filesUnder(path.join(home, '.claude'))).toEqual([IN_BUNDLE])
  })

  it('leaves the alert of a repo without the skills raised', async () => {
    const { projectId } = projectWithRepo()
    expect(await check('repo-without-skills', projectId)).toHaveLength(1)
    await agents.installGoldenRulesSkill('claude', home)
    expect(await check('repo-without-skills', projectId)).toHaveLength(1)
  })

  it("is none in a repo's own .claude too, and one of the bundle's files once another is there", async () => {
    const { projectId, repoPath } = projectWithRepo()
    const repo = async () => (await agents.reviewSkillsStatus(projectId)).repos[0]!
    write(path.join(repoPath, '.claude', ...IN_BUNDLE.split('/')), agents.goldenRulesSkill())
    expect((await repo()).status).toBe('none')
    const other = agents.reviewBundlePaths().find((p) => p !== IN_BUNDLE)!
    write(path.join(repoPath, '.claude', ...other.split('/')), 'x')
    expect((await repo()).status).toBe('outdated')

    await agents.installGoldenRulesSkill('claude', home)
    write(path.join(home, '.claude', ...other.split('/')), 'x')
    expect((await agents.reviewSkillsStatus()).global.status).toBe('outdated')
  })
})

describe('the review skills in the default ~/.claude, with an outdated golden rules file', () => {
  it('names the one file once, as a review skills file, and Update writes it once', async () => {
    await agents.installReviewSkills()
    expect(await check('skills-outdated')).toEqual([])
    write(shared, 'changed\n')

    const [alert, ...others] = await check('skills-outdated')
    expect(others).toEqual([])
    expect(alert!.details).toEqual([`Review skills: ${IN_BUNDLE} (outdated)`])
    expect(await update()).toEqual({ message: 'Updated: Review skills', resolve: true })
    expect(fs.readFileSync(shared, 'utf8').replace(/\r\n/g, '\n')).toBe(agents.goldenRulesSkill())
    expect(await check('skills-outdated')).toEqual([])
  })

  it("still names another CLI's own copy beside it", async () => {
    await agents.installReviewSkills()
    write(shared, 'changed\n')
    write(agents.goldenRulesSkillFile('codex', home), '# old golden rules\n')
    const [alert] = await check('skills-outdated')
    expect(alert!.details).toEqual([
      `Golden rules skill for Codex: ${agents.goldenRulesSkillFile('codex', home)}`,
      `Review skills: ${IN_BUNDLE} (outdated)`,
    ])
    expect(await update()).toEqual({
      message: 'Updated: Golden rules skill for Codex, Review skills',
      resolve: true,
    })
    expect(await check('skills-outdated')).toEqual([])
  })
})

describe('a ~/.claude that is a link to the folder CLAUDE_HOME names, with an outdated golden rules file', () => {
  it('names the one file once, as a review skills file, and Update writes it once', async () => {
    await agents.installReviewSkills()
    fs.mkdirSync(linkedHome, { recursive: true })
    // A junction on Windows, which needs no privilege there (a symlink may); a symlink everywhere else.
    fs.symlinkSync(path.join(home, '.claude'), path.join(linkedHome, '.claude'), 'junction')
    boardHome = linkedHome
    const own = agents.goldenRulesSkillFile('claude', linkedHome)
    expect(own).not.toBe(shared)
    expect(fs.realpathSync.native(own)).toBe(fs.realpathSync.native(shared))
    expect(await check('skills-outdated')).toEqual([])
    write(shared, 'changed\n')

    const [alert, ...others] = await check('skills-outdated')
    expect(others).toEqual([])
    expect(alert!.details).toEqual([`Review skills: ${IN_BUNDLE} (outdated)`])
    expect(await update()).toEqual({ message: 'Updated: Review skills', resolve: true })
    expect(fs.readFileSync(own, 'utf8').replace(/\r\n/g, '\n')).toBe(agents.goldenRulesSkill())
    expect(await check('skills-outdated')).toEqual([])
  })

  it("still names the linked home's own copy when the review skills are not installed", async () => {
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true })
    fs.mkdirSync(linkedHome, { recursive: true })
    fs.symlinkSync(path.join(home, '.claude'), path.join(linkedHome, '.claude'), 'junction')
    boardHome = linkedHome
    const own = agents.goldenRulesSkillFile('claude', linkedHome)
    write(shared, '# old golden rules\n')
    const [alert] = await check('skills-outdated')
    expect(alert!.details).toEqual([`Golden rules skill for Claude Code: ${own}`])
    expect(await update()).toMatchObject({ message: 'Updated: Golden rules skill for Claude Code' })
    expect(fs.readFileSync(shared, 'utf8')).toBe(agents.goldenRulesSkill())
  })
})

// The rule of the skills alert: a CLI's own skill is the review skills' own file only when the two are in
// the same folder (through any link on the way to it) under the same name. A link at the file is not followed.
describe("which golden rules file is the review skills' own: the five layouts", () => {
  const codex = () => agents.goldenRulesSkillFile('codex', home)
  const REVIEW = `Review skills: ${IN_BUNDLE} (outdated)`
  const layouts: {
    layout: string
    /** Lays it out with every golden rules file outdated, and answers the details the alert names. */
    arrange: () => Promise<string[]>
    updated: string
  }[] = [
    {
      layout: 'CLAUDE_HOME at ~/.claude: one file, named once as the review skills',
      arrange: async () => {
        await agents.installReviewSkills()
        write(shared, 'changed\n')
        return [REVIEW]
      },
      updated: 'Updated: Review skills',
    },
    {
      layout: 'a ~/.claude that links to the folder CLAUDE_HOME names: one file, named once',
      arrange: async () => {
        await agents.installReviewSkills()
        fs.mkdirSync(linkedHome, { recursive: true })
        fs.symlinkSync(path.join(home, '.claude'), path.join(linkedHome, '.claude'), 'junction')
        boardHome = linkedHome
        write(shared, 'changed\n')
        return [REVIEW]
      },
      updated: 'Updated: Review skills',
    },
    {
      layout: 'CLAUDE_HOME elsewhere than ~/.claude: two files, each named',
      arrange: async () => {
        await agents.installReviewSkills()
        // The board runs as another home with a `.claude` of its own: CLAUDE_HOME is not that folder.
        boardHome = linkedHome
        const own = agents.goldenRulesSkillFile('claude', linkedHome)
        write(own, '# old golden rules\n')
        write(shared, 'changed\n')
        return [`Golden rules skill for Claude Code: ${own}`, REVIEW]
      },
      updated: 'Updated: Golden rules skill for Claude Code, Review skills',
    },
    {
      layout: "a link at the review skills' file to another CLI's copy: both named",
      arrange: async () => {
        await agents.installReviewSkills()
        write(codex(), 'changed\n')
        fs.rmSync(shared)
        fs.symlinkSync(codex(), shared, 'file')
        return [`Golden rules skill for Codex: ${codex()}`, REVIEW]
      },
      updated: 'Updated: Golden rules skill for Codex, Review skills',
    },
    {
      layout: 'the review skills not installed: the copy of the CLI named by itself',
      arrange: async () => {
        write(shared, '# old golden rules\n')
        return [`Golden rules skill for Claude Code: ${shared}`]
      },
      updated: 'Updated: Golden rules skill for Claude Code',
    },
  ]

  it.each(layouts)('$layout', async ({ arrange, updated }) => {
    const details = await arrange()
    const [alert, ...others] = await check('skills-outdated')
    expect(others).toEqual([])
    expect(alert!.details).toEqual(details)
    // One Update writes every file the alert named, and nothing is outdated after it.
    expect(await update()).toMatchObject({ message: updated })
    expect(await check('skills-outdated')).toEqual([])
  })

  it('names the copy of a CLI by itself when the folder of the review skills cannot be read', async () => {
    // The fifth layout's other half: `unreachable` is a status the review skills give, not a layout of files.
    const spy = vi.spyOn(agents, 'reviewSkillsStatus').mockResolvedValue({
      global: { path: path.join(home, '.claude'), status: 'unreachable', files: [] },
      repos: [],
    } as never)
    try {
      write(shared, '# old golden rules\n')
      const [alert] = await check('skills-outdated')
      expect(alert!.details).toEqual([`Golden rules skill for Claude Code: ${shared}`])
      expect(spy).toHaveBeenCalled()
    } finally {
      spy.mockRestore()
    }
  })
})

describe('the Install skill button in the default ~/.claude', () => {
  it('writes the board skill and the golden rules skill for each CLI, in one result', async () => {
    for (const client of ['claude', 'codex', 'opencode'] as const) {
      const first = await agents.installSkillWithRules(client, home, agents.addressFor(false))
      expect(first.files, client).toEqual([
        { path: path.join(agents.skillDir(client, home), 'SKILL.md'), action: 'created' },
        { path: agents.goldenRulesSkillFile(client, home), action: 'created' },
      ])
      expect(fs.readFileSync(first.files[1]!.path, 'utf8'), client).toBe(agents.goldenRulesSkill())
      expect(
        (await agents.installSkillWithRules(client, home, agents.addressFor(false))).files.map(
          (f) => f.action,
        ),
        client,
      ).toEqual(['unchanged', 'unchanged'])
    }
  })

  it('for Claude Code leaves the review skills not installed and raises no alert', async () => {
    await agents.installSkillWithRules('claude', home, agents.addressFor(false))
    expect(filesUnder(path.join(home, '.claude'))).toEqual(['skills/board/SKILL.md', IN_BUNDLE])
    expect((await agents.reviewSkillsStatus()).global.status).toBe('none')
    expect(await check('skills-outdated')).toEqual([])
  })
})
