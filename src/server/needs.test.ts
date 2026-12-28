import { ChildProcess, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'

// The db module opens SQLite at import; point it at a throwaway directory before anything loads it.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-test-'))
process.env.DATA_DIR = tmp
const repo = path.join(tmp, 'repo')

const git = (...args: string[]) =>
  execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const commit = (file: string, text: string, msg: string) => {
  fs.writeFileSync(path.join(repo, file), text)
  git('add', file)
  git('commit', '-q', '-m', msg)
}

/**
 * main ← feat/a (open work)
 *      ← feat/b: built on feat/a (stacked)
 *      ← feat/c: its own commit, then feat/a merged in (to get past a conflict)
 *      ← feat/d: on its own
 *      ← feat/landed: merged into main
 *      ← feat/gone: merged into main, then deleted
 */
beforeAll(() => {
  fs.mkdirSync(repo)
  git('init', '-q', '-b', 'main')
  git('config', 'user.email', 't@t')
  git('config', 'user.name', 't')
  commit('base.txt', 'base\n', 'base')
  git('checkout', '-q', '-b', 'feat/a')
  commit('a.txt', 'a\n', 'a')
  git('checkout', '-q', '-b', 'feat/b')
  commit('b.txt', 'b\n', 'b')
  git('checkout', '-q', '-b', 'feat/c', 'main')
  commit('c.txt', 'c\n', 'c')
  git('merge', '-q', '--no-ff', '-m', 'merge feat/a', 'feat/a')
  git('checkout', '-q', '-b', 'feat/d', 'main')
  commit('d.txt', 'd\n', 'd')
  git('checkout', '-q', '-b', 'feat/landed', 'main')
  commit('landed.txt', 'landed\n', 'landed')
  git('checkout', '-q', '-b', 'feat/gone', 'main')
  commit('gone.txt', 'gone\n', 'gone')
  git('checkout', '-q', 'main')
  git('merge', '-q', '--no-ff', '-m', 'merge feat/landed', 'feat/landed')
  git('merge', '-q', '--no-ff', '-m', 'merge feat/gone', 'feat/gone')
  git('branch', '-q', '-D', 'feat/gone')
})

let features: typeof import('./features')
let needs: typeof import('./needs')
let projectId: number
const human = { agent: false }
const agent = { agent: true }

beforeAll(async () => {
  features = await import('./features')
  needs = await import('./needs')
  const { db, schema } = await import('#/db')
  projectId = db.insert(schema.projects).values({ name: 'p' }).returning().get().id
  db.insert(schema.repos).values({ projectId, name: 'repo', repoPath: repo, baseBranch: 'main' }).run()
})

const ticket = (title: string, branch: string, extra: Record<string, unknown> = {}) =>
  features.createTicket(projectId, { title, branch, ...extra }, 'claude')

describe('declaring needs', () => {
  it('stores them, checked: not itself, same project, no cycles', async () => {
    const a = ticket('a', 'feat/a')
    const b = ticket('b', 'feat/b')
    const c = ticket('c', 'feat/c')
    await needs.changeTicket(b.id, { needs: [a.id, a.id] }, 'claude', agent)
    expect(needs.needIds(b.id)).toEqual([a.id])

    await expect(needs.changeTicket(b.id, { needs: [b.id] }, 'claude', agent)).rejects.toThrow(/itself/)
    await expect(needs.changeTicket(b.id, { needs: [999_999] }, 'claude', agent)).rejects.toThrow(/no ticket/)
    const { db, schema } = await import('#/db')
    const other = db.insert(schema.projects).values({ name: 'q' }).returning().get().id
    db.insert(schema.repos).values({ projectId: other, name: 'x', repoPath: '/r/x' }).run()
    const elsewhere = features.createTicket(other, { title: 'elsewhere' }, 'me')
    await expect(needs.changeTicket(b.id, { needs: [elsewhere.id] }, 'claude', agent)).rejects.toThrow(
      /another project/,
    )
    // a ← b: a needing b closes the loop; so does it through c.
    await expect(needs.changeTicket(a.id, { needs: [b.id] }, 'claude', agent)).rejects.toThrow(
      `#${b.id} already needs #${a.id}: that would be a cycle`,
    )
    await needs.changeTicket(c.id, { needs: [b.id] }, 'claude', agent)
    await expect(needs.changeTicket(a.id, { needs: [c.id] }, 'claude', agent)).rejects.toThrow(
      /through others: that would be a cycle/,
    )
    // A refused list changes nothing.
    expect(needs.needIds(b.id)).toEqual([a.id])

    const created = await needs.newTicket(projectId, { title: 'e', needs: [a.id, c.id] }, 'claude', agent)
    expect(needs.needIds(created.id)).toEqual([a.id, c.id])
    await needs.changeTicket(created.id, { needs: [] }, 'claude', agent)
    expect(needs.needIds(created.id)).toEqual([])

    // Deleting a ticket takes its needs and what needs it with it.
    await features.deleteTicket(c.id, 'me')
    expect(needs.needIds(b.id)).toEqual([a.id])
  })

  it('shows them on the ticket with whether each is merged, and who needs it', async () => {
    // Its branch is nowhere in the repo, so no other ticket's branch holds work of it (the board would
    // add that as a need).
    const a = ticket('a2', 'feat/none', { prNumber: 7 })
    const landed = ticket('landed', 'feat/landed')
    // Not stacked on anything: only what it declares is among its needs.
    const b = ticket('b2', 'feat/d')
    await needs.changeTicket(b.id, { needs: [a.id, landed.id] }, 'claude', agent)
    const view = await needs.ticketView(b.id)
    expect(view.needs).toEqual([
      {
        id: a.id,
        title: 'a2',
        branch: 'feat/none',
        prNumber: 7,
        status: 'todo',
        merged: false,
        into: 'main',
        auto: false,
      },
      {
        id: landed.id,
        title: 'landed',
        branch: 'feat/landed',
        prNumber: null,
        status: 'todo',
        merged: true,
        into: 'main',
        auto: false,
      },
    ])
    expect((await needs.ticketView(a.id)).neededBy).toEqual([
      { id: b.id, title: 'b2', branch: 'feat/d', prNumber: null, status: 'todo' },
    ])
    const rows = await needs.ticketRows(projectId)
    expect(rows.find((t) => t.id === b.id)!.needs.map((n) => [n.id, n.merged])).toEqual([
      [a.id, false],
      [landed.id, true],
    ])
    expect(rows.find((t) => t.id === a.id)!.needs).toEqual([])
  })
})

describe('with needs', () => {
  it('reads carry the needs, and a move through the needs rule starts the work', async () => {
    const a = ticket('ra', 'feat/a')
    const t = ticket('rd', 'feat/d')
    await needs.changeTicket(t.id, { needs: [a.id] }, 'claude', agent)
    expect(features.getTicket(t.id).startedAt).toBeNull()
    await needs.changeTicket(t.id, { status: 'in_progress' }, 'claude', agent)
    expect(features.getTicket(t.id).startedAt).not.toBeNull()

    const view = await needs.ticketView(t.id)
    expect(view.needs.map((n) => n.id)).toEqual([a.id])

    const row = (await needs.ticketRows(projectId)).find((r) => r.id === t.id)!
    expect(row.needs.map((n) => n.id)).toEqual([a.id])
  })
})

describe("a change to a ticket's needs", () => {
  it('adds or takes off one need of the list as it is now, so a need another writer set meanwhile stays', async () => {
    // The page read the ticket with no needs; an agent declares one before the human's change lands.
    const mine = ticket('mine', 'feat/none-yet')
    const declared = ticket('declared', 'feat/none-yet-2')
    const added = ticket('added', 'feat/landed')
    await needs.changeTicket(mine.id, { needs: [declared.id] }, 'claude', agent)
    await needs.changeTicket(mine.id, { needsAdd: [added.id] }, 'claude', human)
    expect(needs.needIds(mine.id).sort((x, y) => x - y)).toEqual([declared.id, added.id])
    await needs.changeTicket(mine.id, { needsRemove: [added.id] }, 'claude', human)
    expect(needs.needIds(mine.id)).toEqual([declared.id])
    // The same checks as a whole list: not itself, and no cycle.
    await expect(needs.changeTicket(mine.id, { needsAdd: [mine.id] }, 'claude', human)).rejects.toThrow(
      /itself/,
    )
    await expect(
      needs.changeTicket(mine.id, { needsAdd: [declared.id] }, 'claude', human),
    ).resolves.toBeDefined()
  })

  it('goes through while a need is in another project (its repo was moved there), and leaves that need as it is', async () => {
    const repos = await import('./repos')
    const { db, schema } = await import('#/db')
    const project = (name: string) => db.insert(schema.projects).values({ name }).returning().get().id
    const [from, to] = [project('moved from'), project('moved to')]
    const addRepo = (name: string) => {
      const repoPath = path.join(tmp, name)
      execFileSync('git', ['init', '-q', '-b', 'main', repoPath])
      const row = { projectId: from, name, repoPath, baseBranch: 'main' }
      return db.insert(schema.repos).values(row).returning().get().id
    }
    const [stays, moves] = [addRepo('stays'), addRepo('moves')]
    const make = (title: string, repoId: number) =>
      features.createTicket(from, { title, repoId }, 'claude').id
    const [away, kept, added] = [make('away', moves), make('kept', stays), make('added', stays)]
    const mine = make('mine', stays)
    await needs.changeTicket(mine, { needs: [away, kept] }, 'claude', agent)
    await repos.updateRepo(moves, { projectId: to }, 'enrique')
    const shown = async () => (await needs.ticketView(mine)).needs.map((n) => n.id)
    expect(await shown()).toEqual([kept])

    await needs.changeTicket(mine, { needsAdd: [added] }, 'enrique', human)
    expect(await shown()).toEqual([kept, added])
    await needs.changeTicket(mine, { needsRemove: [kept] }, 'enrique', human)
    expect(await shown()).toEqual([added])
    // Naming it is still refused: only what the change does not name is left alone.
    await expect(needs.changeTicket(mine, { needsAdd: [away] }, 'enrique', human)).rejects.toThrow(
      `#${away} is in another project`,
    )
    // Nobody took it off: it is back when its repo is.
    await repos.updateRepo(moves, { projectId: from }, 'enrique')
    expect(await shown()).toEqual([away, added])

    // Named in needsRemove, it goes, from the other project too.
    await repos.updateRepo(moves, { projectId: to }, 'enrique')
    await needs.changeTicket(mine, { needsRemove: [away] }, 'enrique', human)
    expect(needs.needIds(mine)).toEqual([added])
  })
})

describe('merged', () => {
  it('reads the need from git: in the base, done and landed, done and deleted, stacked', async () => {
    const met = async (need: number, on: { baseBranch?: string } = {}) => {
      const t = ticket('t', 'feat/x', on)
      await needs.changeTicket(t.id, { needs: [need] }, 'claude', agent)
      return (await needs.ticketView(t.id)).needs[0]!.merged
    }
    // In the base, whatever its stage.
    expect(await met(ticket('landed', 'feat/landed').id)).toBe(true)
    // Open work, not in the base.
    expect(await met(ticket('a', 'feat/a').id)).toBe(false)
    // Done, but its branch still holds work its base lacks.
    expect(await met(ticket('d', 'feat/d', { status: 'done' }).id)).toBe(false)
    // Done and its branch deleted: branches go once they land.
    expect(await met(ticket('gone', 'feat/gone', { status: 'done' }).id)).toBe(true)
    // Not done and no branch to look at.
    expect(await met(ticket('gone', 'feat/gone').id)).toBe(false)
    expect(await met(ticket('plain', '').id)).toBe(false)
    expect(await met(ticket('plain', '', { status: 'done' }).id)).toBe(true)
    // Built on the needed branch: it counts once that branch is in its own base.
    expect(await met(ticket('a', 'feat/a').id, { baseBranch: 'feat/a' })).toBe(false)
    expect(await met(ticket('landed', 'feat/landed').id, { baseBranch: 'feat/landed' })).toBe(true)
    // Cut from the base and never committed to: in the base, not merged into it, while in progress.
    git('branch', 'feat/cut', 'main')
    expect(await met(ticket('cut', 'feat/cut').id)).toBe(false)
    // Once done, its branch is in the base: as before.
    expect(await met(ticket('cut', 'feat/cut', { status: 'done' }).id)).toBe(true)
    // Built on that branch while it is cut and never committed to: not merged until the need is done.
    git('branch', 'feat/cut-stack', 'main')
    const onCut = { baseBranch: 'feat/cut-stack' }
    expect(await met(ticket('cut stack', 'feat/cut-stack').id, onCut)).toBe(false)
    expect(await met(ticket('cut stack', 'feat/cut-stack', { status: 'done' }).id, onCut)).toBe(true)
  })
})

describe('merged, when a merge commit of the branch carried a change', () => {
  it('is not merged while its fix never reached the base, and is once a real rebase lands', async () => {
    const met = async (need: number) => {
      const t = ticket('t', 'feat/subject')
      await needs.changeTicket(t.id, { needs: [need] }, 'claude', agent)
      return (await needs.ticketView(t.id)).needs[0]!.merged
    }
    // feat/m: its own commit, then main merged in with fix.txt in the merge commit.
    git('checkout', '-q', '-b', 'feat/m', 'main')
    commit('m.txt', 'm\n', 'm work')
    git('checkout', '-q', 'main')
    commit('main-moves.txt', 'main\n', 'main moves')
    git('checkout', '-q', 'feat/m')
    git('merge', '-q', '--no-ff', '--no-commit', 'main')
    commit('fix.txt', 'fix\n', 'fix in the merge')
    // Only its ordinary commit is copied into main: fix.txt never reaches it.
    git('checkout', '-q', 'main')
    git('cherry-pick', 'feat/m^1')
    const m = ticket('m', 'feat/m')
    expect(await met(m.id)).toBe(false)
    const mDone = ticket('m done', 'feat/m', { status: 'done' })
    expect(await met(mDone.id)).toBe(false)
    // A real rebase: its commit copied into main, and merging it would change nothing. Cut before main's
    // last commit, so the copy is a commit of its own (cut from main's tip, it would be the same commit).
    git('checkout', '-q', '-b', 'feat/r', 'main~1')
    commit('r.txt', 'r\n', 'r work')
    git('checkout', '-q', 'main')
    git('cherry-pick', 'feat/r')
    expect(await met(ticket('r', 'feat/r').id)).toBe(true)
  })

  it('is merged once a real rebase landed, though the base has edited the same lines since', async () => {
    const met = async (need: number) => {
      const t = ticket('t', 'feat/subject')
      await needs.changeTicket(t.id, { needs: [need] }, 'claude', agent)
      return (await needs.ticketView(t.id)).needs[0]!.merged
    }
    // feat/late has no merge of its own: its commit is copied into main (main moved on first, so the
    // copy is not a fast-forward), then main edits the same file.
    git('checkout', '-q', '-b', 'feat/late', 'main')
    commit('late.txt', 'one\n', 'late work')
    git('checkout', '-q', 'main')
    commit('main-moves-late.txt', 'moved\n', 'main moves before the copy')
    git('cherry-pick', 'feat/late')
    commit('late.txt', 'two\n', 'main edits late')
    expect(await met(ticket('late', 'feat/late').id)).toBe(true)
    // feat/clean merged main in cleanly, and only its ordinary commit was copied: the merge adds nothing.
    git('checkout', '-q', '-b', 'feat/clean', 'main')
    commit('clean.txt', 'clean\n', 'clean work')
    git('checkout', '-q', 'main')
    commit('main-next.txt', 'next\n', 'main next')
    git('checkout', '-q', 'feat/clean')
    git('merge', '-q', '--no-ff', '-m', 'merge main into feat/clean', 'main')
    git('checkout', '-q', 'main')
    git('cherry-pick', 'feat/clean^1')
    expect(await met(ticket('clean', 'feat/clean').id)).toBe(true)
  })
})

describe('merged, while origin has more of the branch', () => {
  it('is not merged while origin’s copy holds a commit the base lacks, as the local copy is', async () => {
    git('checkout', '-q', '-b', 'feat/o', 'main')
    commit('o.txt', 'o\n', 'o work')
    git('checkout', '-q', 'main')
    git('merge', '-q', '--no-ff', '-m', 'merge feat/o', 'feat/o')
    const local = git('rev-parse', 'feat/o')
    // Another clone pushes one more commit to feat/o: origin has it, this checkout is not pulled yet.
    git('checkout', '-q', '-b', 'other', 'feat/o')
    commit('o2.txt', 'o2\n', 'o2 work')
    const pushed = git('rev-parse', 'HEAD')
    git('checkout', '-q', 'main')
    git('branch', '-q', '-D', 'other')
    git('update-ref', 'refs/remotes/origin/feat/o', pushed)
    try {
      const a = ticket('a', 'feat/o')
      const b = ticket('needs a', 'feat/needs-o')
      await needs.changeTicket(b.id, { needs: [a.id] }, 'claude', agent)
      const merged = async () => (await needs.ticketView(b.id)).needs[0]!.merged
      expect(await merged()).toBe(false)
      // Pulled: origin's copy is the local one again, and it is in main.
      git('update-ref', 'refs/remotes/origin/feat/o', local)
      expect(await merged()).toBe(true)
    } finally {
      git('update-ref', '-d', 'refs/remotes/origin/feat/o')
    }
  })

  it('is not merged while origin’s copy holds a merge that brought a change main lacks', async () => {
    // feat/mo: one commit, merged into main; origin's copy adds a commit and a merge of main with fix.txt.
    git('checkout', '-q', '-b', 'feat/mo', 'main')
    commit('mo.txt', 'mo\n', 'mo work')
    const local = git('rev-parse', 'HEAD')
    git('checkout', '-q', 'main')
    commit('main-mo.txt', 'main\n', 'main moves')
    const mainMoves = git('rev-parse', 'HEAD')
    git('merge', '-q', '--no-ff', '-m', 'merge feat/mo', 'feat/mo')
    git('checkout', '-q', '-b', 'other', local)
    commit('mo2.txt', 'mo2\n', 'mo2 work')
    const ordinary = git('rev-parse', 'HEAD')
    git('merge', '-q', '--no-ff', '--no-commit', mainMoves)
    commit('fix.txt', 'fix\n', 'fix in the merge')
    const pushed = git('rev-parse', 'HEAD')
    // Only the ordinary commit is copied into main: fix.txt never reaches it.
    git('checkout', '-q', 'main')
    git('cherry-pick', ordinary)
    git('update-ref', 'refs/remotes/origin/feat/mo', pushed)
    try {
      const a = ticket('mo', 'feat/mo')
      const b = ticket('needs mo', 'feat/needs-mo')
      await needs.changeTicket(b.id, { needs: [a.id] }, 'claude', agent)
      const merged = async () => (await needs.ticketView(b.id)).needs[0]!.merged
      expect(await merged()).toBe(false)
      // Origin's copy is the local one again: its work is all in main.
      git('update-ref', 'refs/remotes/origin/feat/mo', local)
      expect(await merged()).toBe(true)
    } finally {
      git('update-ref', '-d', 'refs/remotes/origin/feat/mo')
    }
  })
})

describe('merged, while git cannot read the repo', () => {
  it('is not merged when the repo folder is moved away, and is again once it is back', async () => {
    const { db, schema } = await import('#/db')
    const home = path.join(tmp, 'moved')
    const away = `${home}-away`
    fs.mkdirSync(home)
    const inHome = (...args: string[]) =>
      execFileSync('git', args, { cwd: home, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
    inHome('init', '-q', '-b', 'main')
    inHome('config', 'user.email', 't@t')
    inHome('config', 'user.name', 't')
    fs.writeFileSync(path.join(home, 'base.txt'), 'base\n')
    inHome('add', 'base.txt')
    inHome('commit', '-q', '-m', 'base')
    inHome('checkout', '-q', '-b', 'feat/moved')
    fs.writeFileSync(path.join(home, 'moved.txt'), 'moved\n')
    inHome('add', 'moved.txt')
    inHome('commit', '-q', '-m', 'moved work')
    inHome('checkout', '-q', 'main')
    const own = db.insert(schema.projects).values({ name: 'moved' }).returning().get().id
    const moved = db
      .insert(schema.repos)
      .values({ projectId: own, name: 'moved', repoPath: home, baseBranch: 'main' })
      .returning()
      .get()
    // A is done, its branch never landed; B needs it.
    const a = features.createTicket(
      own,
      { title: 'a', status: 'done', repos: [{ repoId: moved.id, branch: 'feat/moved' }] },
      'claude',
    )
    const b = features.createTicket(own, { title: 'b', branch: 'feat/b' }, 'claude')
    await needs.changeTicket(b.id, { needs: [a.id] }, 'claude', agent)
    const merged = async () => (await needs.ticketView(b.id)).needs[0]!.merged
    expect(await merged()).toBe(false)
    fs.renameSync(home, away)
    try {
      // git cannot read the folder: that says nothing, so the need is not met.
      expect(await merged()).toBe(false)
    } finally {
      fs.renameSync(away, home)
    }
    expect(await merged()).toBe(false)
  })
})

describe('done', () => {
  it('is refused while a need is not merged, on every path that changes the status', async () => {
    const { db, schema } = await import('#/db')
    const a = ticket('a', 'feat/a')
    // On its own branch, so the only need it has is the one declared.
    const b = ticket('b', 'feat/d', { tags: ['PR'] })
    await needs.changeTicket(b.id, { needs: [a.id] }, 'claude', agent)
    const reason = `#${b.id} needs #${a.id} (branch feat/a) merged into main first`

    // update_ticket and the board (drag, status select): agent or human.
    await expect(needs.changeTicket(b.id, { status: 'done' }, 'claude', agent)).rejects.toThrow(reason)
    await expect(needs.changeTicket(b.id, { status: 'Done' }, 'me', human)).rejects.toMatchObject({
      status: 409,
      code: 'needs',
    })
    // Any other stage is fine.
    expect((await needs.changeTicket(b.id, { status: 'review' }, 'claude', agent)).status).toBe('review')
    // An agent can never force it.
    await expect(
      needs.changeTicket(b.id, { status: 'done', force: true }, 'claude', agent),
    ).rejects.toMatchObject({ status: 403 })
    // Setting the needs and the status at once is checked against the new needs.
    await expect(
      needs.changeTicket(b.id, { status: 'done', needs: [] }, 'claude', agent),
    ).resolves.toMatchObject({
      status: 'done',
    })
    await needs.changeTicket(b.id, { status: 'review', needs: [a.id] }, 'claude', agent)

    // Approving a PR review moves it to done.
    await expect(needs.judgeTicket(b.id, 'approved', 'me')).rejects.toThrow(reason)
    expect(features.getTicket(b.id).approvedAt).toBeNull()

    // Created straight into done.
    await expect(
      needs.newTicket(
        projectId,
        { title: 'n', branch: 'feat/b', status: 'done', needs: [a.id] },
        'me',
        human,
      ),
    ).rejects.toThrow(/needs #\d+ \(branch feat\/a\) merged into main first/)

    // Deleting a stage whose tickets move to done.
    const { createStage } = await import('./stages')
    const parked = createStage(projectId, { name: 'Parked', kind: 'open' }, 'me')
    await needs.changeTicket(b.id, { status: parked.key }, 'me', human)
    await expect(needs.removeStage(projectId, parked.id, { moveTo: 'done' }, 'me')).rejects.toThrow(reason)
    expect(features.getTicket(b.id).status).toBe(parked.key)
    await needs.removeStage(projectId, parked.id, { moveTo: 'done', force: true }, 'me')
    expect(features.getTicket(b.id).status).toBe('done')

    // The human's override, from the board and from approving, is logged.
    await needs.changeTicket(b.id, { status: 'review' }, 'me', human)
    expect((await needs.changeTicket(b.id, { status: 'done', force: true }, 'me', human)).status).toBe('done')
    await needs.changeTicket(b.id, { status: 'review' }, 'me', human)
    expect((await needs.judgeTicket(b.id, 'approved', 'me', { force: true })).status).toBe('done')
    const log = db
      .select()
      .from(schema.activity)
      .where(eq(schema.activity.refId, b.id))
      .all()
      .filter((r) => r.text.includes('done anyway'))
    expect(log.map((r) => r.text)).toEqual([
      `marked #${b.id} b done anyway, without #${a.id} (branch feat/a) merged into main`,
      `marked #${b.id} b done anyway, without #${a.id} (branch feat/a) merged into main`,
      `marked #${b.id} b done anyway, without #${a.id} (branch feat/a) merged into main`,
    ])

    // Once the need is merged, done goes through.
    const c = ticket('c', 'feat/c')
    const landed = ticket('landed', 'feat/landed')
    await needs.changeTicket(c.id, { needs: [landed.id] }, 'claude', agent)
    expect((await needs.changeTicket(c.id, { status: 'done' }, 'claude', agent)).status).toBe('done')
  })
})

describe('includes', () => {
  it('adds the need itself where the branch certainly holds the work, and lists what it cannot decide', async () => {
    const { db, schema } = await import('#/db')
    const p = db.insert(schema.projects).values({ name: 'inc' }).returning().get().id
    db.insert(schema.repos).values({ projectId: p, name: 'repo', repoPath: repo, baseBranch: 'main' }).run()
    const make = (title: string, branch: string, extra: Record<string, unknown> = {}) =>
      features.createTicket(p, { title, branch, ...extra }, 'claude')
    const a = make('a', 'feat/a')
    const b = make('b', 'feat/b')
    const c = make('c', 'feat/c')
    const d = make('d', 'feat/d')
    make('landed', 'feat/landed')
    const includes = async (id: number) => (await needs.ticketGitView(id, { includes: true })).includes
    const added = async () => {
      await needs.syncAutoNeeds(p)
      return (id: number) => needs.needIds(id)
    }
    // Stacked on feat/a, and feat/a merged in: the board adds the need, so there is nothing to list.
    const needsOf = await added()
    expect(needsOf(b.id)).toEqual([a.id])
    expect(needsOf(c.id)).toEqual([a.id])
    expect(await includes(b.id)).toEqual([])
    expect(await includes(c.id)).toEqual([])
    // feat/a is in both, not the other way round; feat/d took nothing in.
    expect(needsOf(a.id)).toEqual([])
    expect(needsOf(d.id)).toEqual([])
    expect(await includes(a.id)).toEqual([])
    expect(await includes(d.id)).toEqual([])
    // Built on feat/a by its base: still a's unmerged work.
    const stacked = make('stacked', 'feat/b', { baseBranch: 'feat/a' })
    expect((await added())(stacked.id)).toContain(a.id)
    // A finished ticket's work is not asked for: what was added for it goes (it did not land).
    await needs.changeTicket(a.id, { status: 'cancelled' }, 'me', human)
    const after = await added()
    expect(after(b.id)).toEqual([])
    expect(await includes(b.id)).toEqual([])
    // A lane's parent is family, not a need.
    const parent = make('parent', 'feat/a')
    const lane = features.createTicket(p, { title: 'lane', branch: 'feat/b', parentId: parent.id }, 'claude')
    expect((await added())(lane.id)).not.toContain(parent.id)
    expect(await includes(lane.id)).not.toContain(parent.id)

    // Stacked, and then the lower branch moved on: whose the shared commit is cannot be told. Only the
    // hint names it, and no need is added.
    git('checkout', '-q', '-b', 'inc/low', 'main')
    commit('low.txt', 'low\n', 'low')
    git('checkout', '-q', '-b', 'inc/up')
    commit('up.txt', 'up\n', 'up')
    git('checkout', '-q', 'inc/low')
    commit('low2.txt', 'low2\n', 'low2')
    git('checkout', '-q', 'main')
    // The branches are new: the board lists the checkout afresh.
    ;(await import('./push')).dropListings(repo)
    const low = make('low', 'inc/low')
    const up = make('up', 'inc/up')
    expect((await added())(up.id)).toEqual([])
    expect(await includes(up.id)).toEqual([low.id])
    // A need that is declared is not listed either.
    await needs.changeTicket(up.id, { needs: [low.id] }, 'claude', agent)
    expect(await includes(up.id)).toEqual([])
  })
})

describe('the needs the board adds, after an agent’s list dropped one', () => {
  it('adds the need back on the next look, while its branch still holds the other ticket’s work', async () => {
    const { db, schema } = await import('#/db')
    const p = db.insert(schema.projects).values({ name: 'added-back' }).returning().get().id
    db.insert(schema.repos).values({ projectId: p, name: 'repo', repoPath: repo, baseBranch: 'main' }).run()
    // feat/b is built on feat/a, which is not merged.
    const a = features.createTicket(p, { title: 'a', branch: 'feat/a' }, 'claude')
    const b = features.createTicket(p, { title: 'b', branch: 'feat/b' }, 'claude')
    await needs.syncAutoNeeds(p)
    expect(needs.needIds(b.id)).toEqual([a.id])
    // The agent sends back the list it read, then an empty list.
    await needs.changeTicket(b.id, { needs: [a.id] }, 'claude', agent)
    await needs.changeTicket(b.id, { needs: [] }, 'claude', agent)
    expect(needs.needIds(b.id)).toEqual([])
    // Nothing the human removed: the next look finds the commits again and adds the need.
    await needs.syncAutoNeeds(p)
    expect(needs.needIds(b.id)).toEqual([a.id])
  })
})

describe('a need the board added, whose branch was fast-forwarded into the base', () => {
  it('is merged while it is still in progress: the board saw its own commits, so its branch was never empty', async () => {
    const { db, schema } = await import('#/db')
    const p = db.insert(schema.projects).values({ name: 'fast-forwarded' }).returning().get().id
    db.insert(schema.repos).values({ projectId: p, name: 'repo', repoPath: repo, baseBranch: 'main' }).run()
    git('branch', 'ff/base', 'main')
    git('checkout', '-q', '-b', 'ff/a', 'main')
    commit('ff-a.txt', 'a\n', 'ff a')
    git('checkout', '-q', '-b', 'ff/b')
    commit('ff-b.txt', 'b\n', 'ff b')
    git('checkout', '-q', 'main')
    const a = features.createTicket(p, { title: 'a', branch: 'ff/a', status: 'in_progress' }, 'claude')
    const b = features.createTicket(p, { title: 'b', branch: 'ff/b', baseBranch: 'ff/base' }, 'claude')
    // Its branches are new: the listing read by the tests before does not have them.
    ;(await import('./push')).dropListings(repo)
    await needs.syncAutoNeeds(p)
    const need = async () => (await needs.ticketView(b.id)).needs
    expect(await need()).toMatchObject([{ id: a.id, auto: true, merged: false }])
    // The base takes its commit with no merge commit.
    git('update-ref', 'refs/heads/ff/base', 'ff/a')
    ;(await import('./push')).dropListings(repo)
    expect(await need()).toMatchObject([{ id: a.id, auto: true, merged: true }])
  })
})

describe('PR tickets', () => {
  it('are left out of the ticket rows, and get no hand-off when they move to review', async () => {
    const { db, schema } = await import('#/db')
    const needs = await import('./needs')
    const prTickets = await import('./prTickets')
    const features = await import('./features')
    const p = db.insert(schema.projects).values({ name: 'pr needs' }).returning().get().id
    const r = db
      .insert(schema.repos)
      .values({ projectId: p, name: 'app', repoPath: repo, baseBranch: 'main' })
      .returning()
      .get()
    const now = new Date().toISOString()
    const pr = db
      .insert(schema.prs)
      .values({
        projectId: p,
        repoId: r.id,
        number: 12,
        title: 'twelve',
        url: 'https://github.com/acme/app/pull/12',
        author: 'ana',
        headRef: 'feat/a',
        baseRef: 'main',
        headSha: 'abc1234',
        updatedAt: now,
        fetchedAt: now,
      })
      .returning()
      .get()
    const feature = features.createTicket(p, { title: 'feature', branch: 'feat/d' }, 'claude')
    prTickets.openPrTickets(p, () => 'pending')
    const own = db.select().from(schema.tickets).where(eq(schema.tickets.prId, pr.id)).get()!
    expect((await needs.ticketRows(p)).map((t) => t.id)).toEqual([feature.id])
    expect((await needs.ticketView(own.id)).id).toBe(own.id)
    const moved = await needs.changeTicket(own.id, { status: 'review' }, 'enrique', { agent: false })
    expect(moved.status).toBe('review')
    expect(moved).not.toHaveProperty('open')
    expect((await needs.ticketView(own.id)).open).toBeNull()
  })

  it('keeps a refused PATCH whole: the needs it came with are not stored either', async () => {
    const { db, schema } = await import('#/db')
    const needs = await import('./needs')
    const prTickets = await import('./prTickets')
    const features = await import('./features')
    const p = db.insert(schema.projects).values({ name: 'pr refused' }).returning().get().id
    const r = db
      .insert(schema.repos)
      .values({ projectId: p, name: 'app', repoPath: repo, baseBranch: 'main' })
      .returning()
      .get()
    const now = new Date().toISOString()
    const pr = db
      .insert(schema.prs)
      .values({
        projectId: p,
        repoId: r.id,
        number: 13,
        title: 'thirteen',
        url: 'https://github.com/acme/app/pull/13',
        author: 'ana',
        headRef: 'feat/b',
        baseRef: 'main',
        headSha: 'abc1234',
        updatedAt: now,
        fetchedAt: now,
      })
      .returning()
      .get()
    const feature = features.createTicket(p, { title: 'feature', branch: 'feat/d' }, 'claude')
    prTickets.openPrTickets(p, () => 'pending')
    const own = db.select().from(schema.tickets).where(eq(schema.tickets.prId, pr.id)).get()!
    // A PR's ticket has no branch of its own: the PATCH is refused, and the needs it came with stay unstored.
    await expect(
      needs.changeTicket(own.id, { needs: [feature.id], branch: 'x' }, 'claude', agent),
    ).rejects.toThrow(/no branch of its own/)
    expect(needs.needIds(own.id)).toEqual([])
    expect((await needs.ticketView(own.id)).needs).toEqual([])
    // The same for a feature ticket given a repo that does not exist (a 404 from the update).
    await expect(
      needs.changeTicket(feature.id, { needs: [own.id], repoId: 999_999 }, 'claude', agent),
    ).rejects.toMatchObject({ status: 404 })
    expect(needs.needIds(feature.id)).toEqual([])
  })
})

describe("Approved is the human's to put a ticket in", () => {
  it('refuses an agent that moves a ticket there, and lets the human do it', async () => {
    const t = ticket('go-ahead', 'feat/go-ahead', { status: 'review' })
    await expect(needs.changeTicket(t.id, { status: 'approved' }, 'orch', agent)).rejects.toThrow(
      'only the human puts a ticket in Approved',
    )
    expect(features.getTicket(t.id).status).toBe('review')
    await needs.changeTicket(t.id, { status: 'approved' }, 'enrique', { agent: false })
    expect(features.getTicket(t.id).status).toBe('approved')
  })
})

describe('an approved-kind stage with another key', () => {
  it('is refused to an agent by its kind, and the human may move there', async () => {
    const { createStage } = await import('./stages')
    const go = createStage(projectId, { name: 'Go ahead', kind: 'approved' }, 'enrique')
    expect(go.key).not.toBe('approved')
    const t = ticket('go-other-key', 'feat/go-other-key', { status: 'review' })
    await expect(needs.changeTicket(t.id, { status: go.key }, 'orch', agent)).rejects.toThrow(
      'only the human puts a ticket in Approved',
    )
    await expect(needs.changeTicket(t.id, { status: 'approved' }, 'orch', agent)).rejects.toThrow(
      'only the human puts a ticket in Approved',
    )
    await expect(
      needs.newTicket(projectId, { title: 'born there', status: go.key }, 'orch', agent),
    ).rejects.toThrow('only the human puts a ticket in Approved')
    expect(features.getTicket(t.id).status).toBe('review')
    // Only a move into a review stage answers with the hand-off facts: one into Approved answers none.
    const moved = await needs.changeTicket(t.id, { status: go.key }, 'enrique', { agent: false })
    expect(moved.status).toBe(go.key)
    expect(moved).not.toHaveProperty('open')
  })
})

describe('deleting a stage', () => {
  it('into Approved settles the lanes of a parent moved there into the last done stage left', async () => {
    const { createStage } = await import('./stages')
    // A done stage of its own, the last one: deleting it must not send the lanes to its deleted key.
    const shipped = createStage(projectId, { name: 'Shipped', kind: 'done' }, 'enrique')
    const parent = features.createTicket(
      projectId,
      { title: 'shipped parent', status: shipped.key },
      'enrique',
    )
    const lane = features.createTicket(
      projectId,
      { title: 'shipped lane', parentId: parent.id, status: 'in_progress' },
      'claude',
    )
    await needs.removeStage(projectId, shipped.id, { moveTo: 'approved' }, 'enrique')
    expect(features.getTicket(parent.id)).toMatchObject({ status: 'approved', approvedBy: 'enrique' })
    expect(features.getTicket(lane.id).status).toBe('done')
  })
})

describe("Approved, on create and in the PR sync: the human's alone", () => {
  it('refuses an agent that creates a ticket in Approved', async () => {
    await expect(
      needs.newTicket(projectId, { title: 'born approved', status: 'approved' }, 'orch', agent),
    ).rejects.toThrow('only the human puts a ticket in Approved')
    const made = await needs.newTicket(
      projectId,
      { title: 'born in review', status: 'review' },
      'orch',
      agent,
    )
    expect(made.status).toBe('review')
  })
})

describe('the ticket card’s review round', () => {
  it('is the highest round of its spans and run reports from round 6 on, and null below', async () => {
    const { startSpan } = await import('./workTimeline')
    const { writeReport } = await import('./runReports')
    const t = ticket('round card', 'feat/round')
    const roundOf = async () => (await needs.ticketRows(projectId)).find((r) => r.id === t.id)!.reviewRound

    expect(await roundOf()).toBeNull()
    startSpan(projectId, t.id, { phase: 'hunt', round: 5 }, 'claude')
    expect(await roundOf()).toBeNull()
    startSpan(projectId, t.id, { phase: 'hunt', round: 6 }, 'claude')
    expect(await roundOf()).toBe(6)
    // A run report counts too: round 7 from a report is the highest of the ticket's rounds.
    writeReport(
      projectId,
      {
        ticketId: t.id,
        agent: 'hunt',
        round: 7,
        counts: {
          candidates: 0,
          dropped: 0,
          kept: 0,
          patchesWritten: 0,
          patchNone: 0,
          reproduced: 0,
          traced: 0,
          browserProbesDone: 0,
          browserProbesNotDone: 0,
        },
        sections: { brief: 'The seventh round of the review.' },
      },
      'claude',
    )
    expect(await roundOf()).toBe(7)
  })
})

describe('a need in its base, on a ticket still in progress', () => {
  it('is worked out once for the commits, not on each read of the list', async () => {
    const need = ticket('landed, still open', 'feat/landed', { status: 'in_progress' })
    const subject = ticket('on top of it', 'feat/d', { status: 'in_progress' })
    needs.setNeeds(subject.id, [need.id], 'claude', agent)
    const merged = async () =>
      (await needs.ticketRows(projectId)).find((t) => t.id === subject.id)!.needs.map((n) => n.merged)
    expect(await merged()).toEqual([true])
    const processes = ChildProcess.prototype as unknown as { spawn: (o: { args: string[] }) => unknown }
    const spawn = processes.spawn
    const walks: string[] = []
    processes.spawn = function (o) {
      if (o.args.includes('--first-parent')) walks.push(o.args.join(' '))
      return spawn.call(this, o)
    }
    try {
      expect(await merged()).toEqual([true])
    } finally {
      processes.spawn = spawn
    }
    expect(walks).toEqual([])
  })
})
