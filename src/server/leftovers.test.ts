import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { eq } from 'drizzle-orm'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Folder, Found, Origin, Proc, Reader, Registered, Rules } from './leftovers'

// The db module opens SQLite at import; point it at a throwaway directory before anything loads it.
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-leftovers-')))
process.env.DATA_DIR = path.join(tmp, 'data')
process.env.BOARD_ENV = 'test'

let left: typeof import('./leftovers')
let db: typeof import('#/db').db
let schema: typeof import('#/db').schema
let runs: typeof import('./runs')
let processStart: typeof import('./runsLeftBehind').processStart
let real: typeof left.machine

vi.mock('./runs', async (original) => {
  const actual = await original<typeof import('./runs')>()
  return { ...actual, activeRuns: vi.fn(actual.activeRuns) }
})
vi.mock('./cleanup', async (original) => {
  const actual = await original<typeof import('./cleanup')>()
  return { ...actual, deleteOff: vi.fn(actual.deleteOff) }
})

beforeAll(async () => {
  left = await import('./leftovers')
  ;({ db, schema } = await import('#/db'))
  runs = await import('./runs')
  ;({ processStart } = await import('./runsLeftBehind'))
  real = { ...left.machine }
}, 60_000)

afterEach(() => {
  Object.assign(left.machine, real)
  left.forgetLeftovers()
  vi.mocked(runs.activeRuns).mockReset().mockReturnValue([])
})

const HOUR = 3_600_000
const BOARD = 900

const proc = (pid: number, over: Partial<Proc> = {}): Proc => ({
  pid,
  ppid: 1,
  group: pid,
  start: `s${pid}`,
  ageMs: 30 * HOUR,
  terminal: false,
  cpuMs: 0,
  manager: false,
  ...over,
})
const AGENT: Origin = { agent: true, owners: [], unnamed: false }
/** Of an agent that names no pid: Codex, OpenCode 2, or a ticket's number alone. */
const NAMELESS: Origin = { ...AGENT, unnamed: true }
const ticket = (id: number) => ({ id, title: `Ticket ${id}`, projectId: 1, project: 'Shop' })

/** Classifies a table in which 100 is a leftover of closed ticket 7, changed as the test says. */
function classify(
  over: {
    procs?: Proc[]
    origins?: Record<number, Origin | null>
    folders?: Record<number, Folder | null>
    registered?: Partial<Registered>
    rules?: Partial<Rules>
    ended?: number[]
  } = {},
): Found[] {
  const procs = over.procs ?? [proc(100)]
  const known = <T>(given: Record<number, T | null> | undefined, fallback: T) =>
    new Map(
      procs.flatMap((p) => {
        const value = given?.[p.pid]
        return value === null ? [] : [[p.pid, value ?? fallback] as [number, T]]
      }),
    )
  return left.classify({
    procs: [proc(1, { ppid: 0 }), proc(BOARD, { ppid: 1 }), ...procs],
    origins: known(over.origins, AGENT),
    folders: known(over.folders, { path: '/wt/closed', gone: false }),
    registered: {
      working: ['/wt/open'],
      closed: [{ key: '/wt/closed', ticket: ticket(7) }],
      ...over.registered,
    },
    rules: { self: BOARD, minAgeMs: 24 * HOUR, held: new Set(), hidden: () => false, ...over.rules },
    ended: new Set(over.ended),
    key: (folder) => folder,
  })
}
const pids = (found: Found[]) => found.map((f) => f.top.pid)

describe('what is a leftover', () => {
  it('an orphan an agent started in the worktree of a closed ticket', () => {
    expect(classify()).toMatchObject([
      { top: { pid: 100 }, reason: 'ticket-closed', ticket: { id: 7 }, folder: '/wt/closed' },
    ])
  })

  it('an orphan an agent started in a folder that is gone, registered or not', () => {
    expect(classify({ folders: { 100: { path: '/tmp/x', gone: true } } })).toMatchObject([
      { reason: 'folder-gone', ticket: null, folder: '/tmp/x' },
    ])
    expect(classify({ folders: { 100: { path: '/wt/closed/app', gone: true } } })).toMatchObject([
      { reason: 'folder-gone', ticket: { id: 7 } },
    ])
  })

  it('not one in a folder that is there and no ticket has', () => {
    expect(classify({ folders: { 100: { path: '/home/me/shop', gone: false } } })).toEqual([])
  })

  it('not one with no agent in its environment (an editor, a server a person started), nor one that cannot be read', () => {
    expect(classify({ origins: { 100: { agent: false, owners: [], unnamed: false } } })).toEqual([])
    expect(classify({ origins: { 100: null } })).toEqual([])
    expect(classify({ folders: { 100: null } })).toEqual([])
  })

  it('not one with a terminal, on it or on anything under it', () => {
    expect(classify({ procs: [proc(100, { terminal: true })] })).toEqual([])
    const shell = [proc(100), proc(101, { ppid: 100 }), proc(102, { ppid: 101, terminal: true })]
    expect(classify({ procs: shell })).toEqual([])
    expect(pids(classify({ procs: shell.map((p) => ({ ...p, terminal: false })) }))).toEqual([100])
  })

  it('not one younger than the age asked for', () => {
    expect(classify({ procs: [proc(100, { ageMs: 23.9 * HOUR })] })).toEqual([])
    expect(pids(classify({ procs: [proc(100, { ageMs: 24 * HOUR })] }))).toEqual([100])
    expect(pids(classify({ procs: [proc(100, { ageMs: HOUR })], rules: { minAgeMs: HOUR / 2 } }))).toEqual([
      100,
    ])
  })

  it('not one whose parent is there: any process but init and a user service manager', () => {
    const under = (parent: Proc) =>
      classify({ procs: [parent, proc(100, { ppid: 50 })], origins: { 50: null } })
    expect(under(proc(50))).toEqual([])
    expect(pids(under(proc(50, { manager: true })))).toEqual([100])
    // A parent the table does not have.
    expect(classify({ procs: [proc(100, { ppid: 51 })] })).toEqual([])
  })

  it('not one whose agent is alive', () => {
    const owned = (owner: Proc, rules: Partial<Rules> = {}) =>
      classify({
        procs: [proc(100), owner],
        origins: { 100: { agent: true, owners: [60], unnamed: false } },
        rules,
      })
    expect(owned(proc(60, { ppid: 2, ageMs: 40 * HOUR }))).toEqual([])
    // Started in the same instant: not younger.
    expect(owned(proc(60, { ppid: 2 }))).toEqual([])
    // Its pid went to a process younger than what the agent started.
    expect(pids(owned(proc(60, { ppid: 2, ageMs: HOUR })))).toEqual([100])
    // Gone, or another user's that this one may not see.
    expect(pids(owned(proc(61, { ppid: 2 })))).toEqual([100])
    expect(owned(proc(61, { ppid: 2 }), { hidden: (pid) => pid === 60 })).toEqual([])
  })

  it('not one with something under it whose agent is alive, unless that agent is in the tree too', () => {
    const procs = [proc(100), proc(101, { ppid: 100 }), proc(60, { ppid: 2, ageMs: 40 * HOUR })]
    expect(classify({ procs, origins: { 101: { agent: true, owners: [60], unnamed: false } } })).toEqual([])
    expect(
      pids(classify({ procs, origins: { 101: { agent: true, owners: [100], unnamed: false } } })),
    ).toEqual([100])
  })

  it('not one in a folder of a ticket in work, gone or not, itself or anything under it', () => {
    for (const gone of [true, false]) {
      expect(classify({ folders: { 100: { path: '/wt/open', gone } } })).toEqual([])
      expect(classify({ folders: { 100: { path: '/wt/open/app/dist', gone } } })).toEqual([])
    }
    const procs = [proc(100), proc(101, { ppid: 100 })]
    expect(classify({ procs, folders: { 101: { path: '/wt/open', gone: false } } })).toEqual([])
    expect(classify({ procs, folders: { 101: null } })).toEqual([])
    expect(pids(classify({ procs, folders: { 101: { path: '/', gone: false } } }))).toEqual([100])
  })

  it('not one whose folder is registered on a closed and on an open ticket at once', () => {
    expect(classify({ registered: { working: ['/wt/closed'] } })).toEqual([])
  })

  it('one in a folder inside the worktree, never in a sibling whose name starts the same', () => {
    expect(pids(classify({ folders: { 100: { path: '/wt/closed/app', gone: false } } }))).toEqual([100])
    expect(classify({ folders: { 100: { path: '/wt/closed-2', gone: false } } })).toEqual([])
    // Nor does a ticket in work keep its sibling.
    expect(pids(classify({ folders: { 100: { path: '/wt/open-2', gone: true } } }))).toEqual([100])
  })

  it('names the ticket of the nearest worktree, the latest one when several had it', () => {
    const closed = [
      { key: '/wt/closed', ticket: ticket(7) },
      { key: '/wt/closed/inner', ticket: ticket(5) },
      { key: '/wt/closed/inner', ticket: ticket(6) },
    ]
    const folders = { 100: { path: '/wt/closed/inner/app', gone: false } }
    expect(classify({ registered: { closed }, folders })[0]!.ticket).toMatchObject({ id: 6 })
  })

  it('not the board, what holds it or what is under it', () => {
    // The board under a script an agent started.
    const over = [proc(100), proc(BOARD, { ppid: 100 })]
    expect(classify({ procs: over })).toEqual([])
    // The board as a container's init: what it takes in is its own.
    expect(classify({ rules: { self: 1 } })).toEqual([])
    // A child of the board, whose parent is the board.
    expect(classify({ procs: [proc(100, { ppid: BOARD })] })).toEqual([])
    expect(classify({ rules: { self: 100 } })).toEqual([])
  })

  it('not a run or a resumed agent the board started, nor what holds one', () => {
    expect(classify({ rules: { held: new Set([100]) } })).toEqual([])
    const procs = [proc(100), proc(101, { ppid: 100 })]
    expect(classify({ procs, rules: { held: new Set([101]) } })).toEqual([])
  })

  it('one with something under it that ended while it was read, but not one that ended itself', () => {
    const procs = [proc(100), proc(101, { ppid: 100 }), proc(102, { ppid: 101 })]
    const unread = { origins: { 101: null }, folders: { 101: null } }
    expect(classify({ procs, ...unread })).toEqual([])
    const [found] = classify({ procs, ...unread, ended: [101] })
    expect(found!.all.map((p) => p.pid)).toEqual([100, 102])
    expect(classify({ procs, ended: [100] })).toEqual([])
  })

  it('is the topmost orphan with its whole tree, once', () => {
    const procs = [proc(102, { ppid: 101 }), proc(101, { ppid: 100 }), proc(100), proc(103, { ppid: 100 })]
    const found = classify({ procs })
    expect(pids(found)).toEqual([100])
    expect(found[0]!.all.map((p) => p.pid)).toEqual([100, 101, 103, 102])
  })
})

describe('whether the agent is gone', () => {
  /** 100 with 101 under it, 101 of the given origin, beside 50; `clis` says what runs an agent CLI. */
  const gone = (origin: Origin, clis: Record<number, boolean>, over: Partial<Proc> = {}) => {
    const top = proc(100)
    const under = proc(101, { ppid: 100, ageMs: 26 * HOUR })
    const other = proc(50, { ppid: 2, ageMs: 40 * HOUR, ...over })
    return left.agentGone(
      { top, all: [top, under] },
      [top, under, other],
      new Map([
        [100, AGENT],
        [101, origin],
      ]),
      new Map(Object.entries({ 50: false, 100: false, 101: false, ...clis }).map(([k, v]) => [Number(k), v])),
    )
  }

  it('not when the tree is an agent CLI or holds one, whoever started it', () => {
    expect(gone(AGENT, {})).toBe(true)
    expect(gone(AGENT, { 100: true })).toBe(false)
    expect(gone(AGENT, { 101: true })).toBe(false)
  })

  it('not when it names no pid and an agent CLI is older: a younger one cannot have started it', () => {
    expect(gone(NAMELESS, {})).toBe(true)
    expect(gone(NAMELESS, { 50: true })).toBe(false)
    expect(gone(NAMELESS, { 50: true }, { ageMs: 26 * HOUR })).toBe(false)
    expect(gone(NAMELESS, { 50: true }, { ageMs: 25 * HOUR })).toBe(true)
    // One that names its agent does not ask for the others.
    expect(gone(AGENT, { 50: true })).toBe(true)
  })
})

describe('what is read of a process', () => {
  it('takes from an environment only the marks of an agent and the pid of its owner', () => {
    expect(left.originOf(['CLAUDECODE=1', 'CLAUDE_PID=42', 'API_KEY=secret'])).toEqual({
      agent: true,
      owners: [42],
      unnamed: false,
    })
    expect(left.originOf(['OPENCODE=1', 'OPENCODE_PID=43'])).toEqual({
      agent: true,
      owners: [43],
      unnamed: false,
    })
    for (const entry of [
      'CODEX_THREAD_ID=x',
      'CODEX_CI=1',
      'BOARD_TICKET_ID=9',
      'OPENCODE=1',
      'CLAUDECODE=1',
    ])
      expect(left.originOf([entry])).toEqual({ agent: true, owners: [], unnamed: true })
    // The ticket's number is passed on by the agent that names itself; Codex under Claude Code names nobody.
    const claude = ['BOARD_TICKET_ID=9', 'CLAUDECODE=1', 'CLAUDE_PID=42']
    expect(left.originOf(claude).unnamed).toBe(false)
    expect(left.originOf([...claude, 'CODEX_THREAD_ID=x'])).toEqual({
      agent: true,
      owners: [42],
      unnamed: true,
    })
    expect(
      left.originOf(['CLAUDECODE=', 'MY_CLAUDECODE=1', 'PATH=CLAUDECODE=1', 'CLAUDE_PID=x', 'x']),
    ).toEqual({
      agent: false,
      owners: [],
      unnamed: false,
    })
  })

  it('knows an agent CLI by its program, or by the script its interpreter runs', () => {
    const cli = (...argv: string[]) => left.isAgentCli(argv)
    for (const argv of [
      ['claude', '-p', 'x'],
      ['/opt/agent-tools/claude'],
      ['claude --resume'],
      ['/home/me/.local/share/claude/versions/2.1.9', '-p'],
      ['/usr/lib/node_modules/@openai/codex/vendor/x/codex/codex', 'exec'],
      ['/usr/lib/node_modules/opencode-ai/bin/.opencode', 'serve'],
      ['node', '/usr/local/bin/claude'],
      ['node', '--no-warnings', '/usr/local/bin/codex', 'exec'],
      ['/usr/bin/node', '/usr/lib/node_modules/@anthropic-ai/claude-code/cli.js'],
      ['node', '/usr/lib/node_modules/@openai/codex/bin/codex.js'],
      ['bun', 'run', '/usr/lib/node_modules/opencode-ai/bin/opencode'],
      ['bash', '/usr/local/bin/claude'],
    ])
      expect(cli(...argv), argv.join(' ')).toBe(true)
    for (const argv of [
      ['node', 'server.mjs', 'claude'],
      ['node', '/home/me/.claude/board-slot.mjs'],
      ['bash', '-c', 'claude -p x'],
      ['vim', 'claude'],
      ['claude-desktop'],
      ['node', '/srv/codex/server.mjs'],
      [],
    ])
      expect(cli(...argv), argv.join(' ')).toBe(false)
  })

  it('shortens a command to its program and script, without its arguments', () => {
    const short = (...argv: string[]) => left.shortCommand(argv, '/wt/a')
    expect(short('/usr/bin/node', '.output/server/index.mjs', '--token', 'hunter2')).toBe(
      'node .output/server/index.mjs',
    )
    expect(short('node', '--import', 'tsx', '--max-old-space-size=99', '/wt/a/src/x.ts')).toBe(
      'node src/x.ts',
    )
    expect(short('node', '/usr/lib/pnpm/bin/pnpm.cjs', 'dev')).toBe('node pnpm.cjs')
    expect(short('python3.12', '-m', 'http.server', '8000')).toBe('python3.12 http.server')
    expect(short('bun', 'run', 'dev.ts')).toBe('bun dev.ts')
    expect(short('/opt/bin/api', '--key=hunter2', 'hunter2')).toBe('api')
    // The value of an option this does not know is no script, whatever comes after it.
    expect(short('bun', '--define', 'KEY:hunter2', 'run', 'app.ts')).toBe('bun app.ts')
    expect(short('node', '--title', 'hunter2')).toBe('node')
    expect(short('node', '--title', 'hunter2', 'hunter3')).toBe('node')
    expect(short('deno', 'run', '--location', 'https://me:hunter2@host/x.js', 'main.ts')).toBe('deno main.ts')
    expect(short('node', '--env-file', '.env', '/wt/a/server.mjs')).toBe('node server.mjs')
    // A script run from an address: its file, never the user or the query in it.
    expect(short('deno', 'run', 'https://me:hunter2@host/lib/serve.ts?token=hunter2#x')).toBe('deno serve.ts')
    expect(short('deno', 'run', 'https://me:hunter2@host')).toBe('deno')
    expect(short('deno', 'run', 'data:text/javascript,run("hunter2")')).toBe('deno')
    // `-r` takes a value for node alone: here the script is the word after it, never the one after that.
    expect(short('bash', '-r', 'deploy', 'hunter2')).toBe('bash')
    expect(short('bash', '-o', 'pipefail', 'run/deploy', 'hunter2')).toBe('bash run/deploy')
    // The program is on the command line itself, or comes from its input.
    expect(short('bash', '-lc', 'curl -H "Authorization: hunter2"')).toBe('bash')
    expect(short('node', '-e', 'run("hunter2")')).toBe('node')
    expect(short('node', '--eval', 'run("hunter2")')).toBe('node')
    expect(short('python3', '-', 'hunter2')).toBe('python3')
    expect(short('bash', '-s', 'hunter2')).toBe('bash')
    expect(short('python3', '-c', 'run()', '-m', 'hunter2')).toBe('python3')
    expect(short('python3', '-u', 'deploy', '-m', 'hunter2')).toBe('python3')
    expect(short('python3', '-u', '-m', 'http.server')).toBe('python3 http.server')
    // A title a program gave itself holds its arguments too.
    expect(short('npm run dev --token=hunter2')).toBe('npm')
    expect(short('-zsh')).toBe('zsh')
    expect(short('')).toBe('')
  })

  it('reads /proc/<pid>/stat, whatever the name holds, and a dead process not at all', () => {
    const stat = (state: string, tty: number, name = 'node) S 1 (x') =>
      `321 (${name}) ${state} 1 320 319 ${tty} -1 4194560 1 2 3 4 1500 500 7 8 20 0 11 0 360000 9 10`
    expect(left.parseStat(stat('S', 0), 7200)).toMatchObject({
      pid: 321,
      ppid: 1,
      group: 320,
      terminal: false,
      start: '360000',
      ageMs: HOUR,
      cpuMs: 20_000,
    })
    expect(left.parseStat(stat('R', 34816), 7200)).toMatchObject({ terminal: true })
    expect(left.parseStat(stat('Z', 0), 7200)).toBeNull()
    expect(left.parseStat('', 7200)).toBeNull()
  })

  it('tells a deleted folder from one whose name ends the same, and from one made again', async () => {
    const at = path.join(tmp, 'folders')
    const named = path.join(at, 'old (deleted)')
    fs.mkdirSync(named, { recursive: true })
    expect(await left.linuxFolder(at)).toEqual({ path: at, gone: false })
    expect(await left.linuxFolder(named)).toEqual({ path: named, gone: false })
    expect(await left.linuxFolder(`${at}/none (deleted)`)).toEqual({ path: `${at}/none`, gone: true })
    expect(await left.linuxFolder(`${at} (deleted)`)).toEqual({ path: at, gone: false })
    expect(await left.linuxFolder('(unreachable)/x')).toBeNull()
  })

  it('reads the ps of macOS: ages, terminals and times, without zombies', () => {
    const now = Date.parse('Mon Dec 28 12:00:00 2026')
    const text = [
      '    1     0     1 Mon Dec  7 08:00:00 2026     ??        12:34.56 Ss',
      '  501     1   501 Sun Dec 27 11:00:00 2026     ??      1234:05.50 S',
      '  502   501   501 Mon Dec 28 11:59:30 2026     ttys003    0:00.02 S+',
      '  503   501   501 Mon Dec 28 11:59:30 2026     ??         0:00.00 Z',
      'ps: something else',
      '',
    ].join('\n')
    expect(left.parsePs(text, now)).toEqual([
      expect.objectContaining({ pid: 1, ppid: 0, start: 'Mon Dec  7 08:00:00 2026', terminal: false }),
      proc(501, { start: 'Sun Dec 27 11:00:00 2026', ageMs: 25 * HOUR, cpuMs: 74_045_500 }),
      expect.objectContaining({ pid: 502, ppid: 501, group: 501, ageMs: 30_000, terminal: true }),
    ])
    expect(left.parseTime('1-02:03:04')).toBe(93_784_000)
  })

  it('reads the lsof of macOS, leaving out a folder it could not name in full', () => {
    const text = [
      'p501',
      'fcwd',
      'n/Users/me/wt a',
      'p502',
      'fcwd',
      'n/Users/me/wt (readdir: Permission denied)',
      'p503',
      'fcwd',
      'n/Users/me/caf\\xc3\\xa9',
      'p504',
      'fcwd',
      'nunknown',
      'p505',
      'fcwd',
      'n/tmp/x',
    ].join('\n')
    expect([...left.parseLsof(text)]).toEqual([
      [501, '/Users/me/wt a'],
      [505, '/tmp/x'],
    ])
    expect([...left.parsePidLines('  501 node a.js CLAUDECODE=1\n 502   2048\nx')]).toEqual([
      [501, 'node a.js CLAUDECODE=1'],
      [502, '2048'],
    ])
  })

  /** A Mac of made-up output: `ps` for its whole table, for some pids and for one column, and `lsof`. */
  function mac(
    over: {
      command?: string[]
      comm?: string[]
      environment?: string
      alive?: string[]
      hidden?: number[]
    } = {},
  ) {
    const line = (pid: number, ppid: number, day: number) =>
      `  ${pid} ${ppid} 501 Mon Dec  ${day} 08:00:00 2026     ??         0:01.00 S`
    const table = [line(400, 300, 6), line(501, 1, 7), line(502, 501, 8)].map((l) =>
      l.replace('Mon Dec  6', 'Sun Dec  6').replace('Mon Dec  8', 'Tue Dec  8'),
    )
    const asked: string[][] = []
    const reader = left.macReader(
      (file, args) => {
        asked.push([file, ...args])
        const pids = args.includes('-p') ? args[args.indexOf('-p') + 1]!.split(',') : null
        const of = (lines: string[]) =>
          lines.filter((l) => !pids || pids.includes(l.trim().split(' ')[0]!)).join('\n')
        if (file.endsWith('lsof')) return Promise.resolve('p501\nfcwd\nn/no/such/folder')
        if (args.includes('-E'))
          return Promise.resolve(`  501 node server.mjs ${over.environment ?? 'CLAUDECODE=1 CLAUDE_PID=99'}`)
        if (args.includes('comm=')) return Promise.resolve(of(over.comm ?? ['  400 vim', '  501 node']))
        if (args.includes('command='))
          return Promise.resolve(of(over.command ?? ['  400 vim', '  501 node server.mjs']))
        if (args.includes('rss=')) return Promise.resolve('  501 2048')
        return Promise.resolve(pids ? of(over.alive ?? [table[0]!, table[1]!]) : table.join('\n'))
      },
      (pid) => (over.hidden ?? []).includes(pid),
    )
    Object.assign(left.machine, { reader, minAgeMs: () => 24 * HOUR })
    vi.useFakeTimers({ now: Date.parse('Mon Dec 28 12:00:00 2026'), toFake: ['Date'] })
    return { asked, table }
  }
  const macList = async () => {
    left.forgetLeftovers()
    return (await left.leftovers()).items.map((i) => [i.pid, i.command, i.processes])
  }
  afterEach(() => {
    vi.useRealTimers()
  })

  it('on macOS lists a tree of which a process ended between ps and lsof, not one lsof cannot read', async () => {
    const { table } = mac()
    expect(await macList()).toEqual([[501, 'node server.mjs', 1]])
    mac({ alive: table })
    expect(await macList()).toEqual([])
  })

  it("asks the machine it reads, and no other, whether an agent is another user's process", async () => {
    // Every pid of the machine this test runs on is another user's: none of them is on the made-up one.
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' })
    })
    try {
      mac()
      expect(await macList()).toEqual([[501, 'node server.mjs', 1]])
      mac({ hidden: [99] })
      expect(await macList()).toEqual([])
      expect(kill).not.toHaveBeenCalled()
      expect(left.linuxReader.hidden(99)).toBe(true)
    } finally {
      kill.mockRestore()
    }
  })

  it('on macOS knows an agent CLI, with spaces in its path too, and reads command lines only for a candidate', async () => {
    const environment = 'CODEX_THREAD_ID=x'
    mac({ environment })
    expect(await macList()).toEqual([[501, 'node server.mjs', 1]])
    const line = '/Users/me/Library/Application Support/Claude/claude-code/2.1.9/claude'
    mac({
      environment,
      comm: [`  400 ${line}`, '  501 node'],
      command: [`  400 ${line} -p x`, '  501 node server.mjs'],
    })
    expect(await macList()).toEqual([])
    mac({
      environment,
      comm: ['  400 node', '  501 node'],
      command: ['  400 node /Users/me/my tools/codex', '  501 node server.mjs'],
    })
    expect(await macList()).toEqual([])
    // ps names in brackets a program whose arguments it may not read.
    mac({
      environment,
      comm: ['  400 (node)', '  501 node'],
      command: ['  400 (node)', '  501 node server.mjs'],
    })
    expect(await macList()).toEqual([])
    const { asked } = mac({ environment: 'PATH=/bin' })
    expect(await macList()).toEqual([])
    expect(asked.some((a) => a.includes('comm='))).toBe(false)
  })

  it('has a reader for Linux and macOS alone', () => {
    expect(left.readerFor('linux')).toBeTruthy()
    expect(left.readerFor('darwin')).toBeTruthy()
    expect(left.readerFor('win32')).toBeNull()
  })
})

let projects = 0
/** A project with its own checkout, and a ticket in it with a workspace at `folder`. */
function register(
  folder: string,
  over: { status?: string; archivedAt?: string } = {},
  checkout = `/repo-${projects}`,
) {
  const projectId = db
    .insert(schema.projects)
    .values({ name: `Shop ${++projects}` })
    .returning()
    .get().id
  db.insert(schema.repos).values({ projectId, name: 'repo', repoPath: checkout }).run()
  const row = db
    .insert(schema.tickets)
    .values({ projectId, title: 'Old work', status: 'done', createdBy: 'ada', ...over })
    .returning()
    .get()
  db.insert(schema.workspaces).values({ ticketId: row.id, name: 'w', path: folder }).run()
  return row
}

describe('the folders of tickets', () => {
  beforeEach(() => {
    db.delete(schema.projects).run()
  })
  const keys = () => {
    const { working, closed } = left.registeredFolders()
    return { working, closed: closed.map((c) => c.key) }
  }

  it('are kept while the ticket is in work, and left once it is done, cancelled or archived', () => {
    register('/wt/doing', { status: 'in_progress' })
    register('/wt/todo', { status: 'todo' })
    register('/wt/done')
    register('/wt/archived', { status: 'in_progress', archivedAt: new Date().toISOString() })
    register('')
    expect(keys()).toEqual({ working: ['/wt/doing', '/wt/todo'], closed: ['/wt/done', '/wt/archived'] })
  })

  it("leave out a project's own checkout, and a folder that holds one", () => {
    register('/code/shop', {}, '/code/shop')
    register('/code', {}, '/code/other')
    register('/code/shop/.worktrees/a', {}, '/code/shop')
    expect(keys().closed).toEqual(['/code/shop/.worktrees/a'])
  })

  it('follow a link to where the folder is', () => {
    const at = path.join(tmp, 'linked')
    fs.mkdirSync(at)
    fs.symlinkSync(at, `${at}-link`)
    register(`${at}-link/`)
    expect(keys().closed).toEqual([at])
  })
})

/** A machine of the test's own: a table that the signals change. */
function fakeMachine(table: Proc[], folder = '/wt/closed', over: Partial<Reader> = {}) {
  const signals: string[] = []
  const reads = { table: 0 }
  const state = { table }
  const each = <T>(pids: number[], value: T) => Promise.resolve(new Map(pids.map((pid) => [pid, value])))
  const reader: Reader = {
    table: () => {
      reads.table++
      return Promise.resolve([...state.table])
    },
    origins: (pids) => each(pids, AGENT),
    folders: (pids) => each(pids, { path: folder, gone: true }),
    clis: (pids) => each(pids, false),
    about: (pids) => each(pids, { command: 'node server.mjs', memory: 1024 }),
    alive: (procs) =>
      Promise.resolve(
        procs
          .filter((p) => state.table.some((q) => q.pid === p.pid && q.start === p.start))
          .map((p) => p.pid),
      ),
    hidden: () => false,
    ...over,
  }
  Object.assign(left.machine, {
    reader,
    minAgeMs: () => 24 * HOUR,
    start: (pid: number) => state.table.find((p) => p.pid === pid)?.start ?? null,
    signal: (pid: number, signal: string) => {
      signals.push(`${signal} ${pid}`)
      state.table = state.table.filter((p) => p.pid !== pid)
    },
    termWaitMs: 50,
    killWaitMs: 50,
  })
  return { signals, reads, state }
}
const seen = (pid: number) => ({ pid, start: `s${pid}` })

describe('the list', () => {
  it('adds up the tree: its processes, memory and CPU', async () => {
    fakeMachine([
      proc(100, { cpuMs: 15 * HOUR }),
      proc(101, { ppid: 100, ageMs: 10 * HOUR, cpuMs: 10 * HOUR }),
    ])
    left.machine.now = () => Date.parse('2026-12-28T12:00:00Z')
    expect(await left.leftovers()).toEqual({
      supported: true,
      stopOff: null,
      items: [
        {
          pid: 100,
          start: 's100',
          command: 'node server.mjs',
          reason: 'folder-gone',
          ticket: null,
          folder: '/wt/closed',
          startedAt: '2026-12-27T06:00:00.000Z',
          cpu: 150,
          memory: 2048,
          processes: 2,
        },
      ],
    })
  })

  it('is in the order they started, whatever CPU they use', async () => {
    fakeMachine([proc(100, { cpuMs: HOUR }), proc(110, { ageMs: 50 * HOUR }), proc(90)])
    expect((await left.leftovers()).items.map((i) => i.pid)).toEqual([110, 90, 100])
  })

  it('reads the machine once for those who ask together, and again some seconds later', async () => {
    const { reads } = fakeMachine([proc(100)])
    let now = 1_000_000
    left.machine.now = () => now
    await Promise.all([left.leftovers(), left.leftovers()])
    now += 4_000
    await left.leftovers()
    expect(reads.table).toBe(1)
    now += 2_000
    await left.leftovers()
    expect(reads.table).toBe(2)
  })

  it('is empty, and stops nothing, where a working folder cannot be known', async () => {
    left.machine.reader = null
    expect(await left.leftovers()).toEqual({ supported: false, stopOff: null, items: [] })
    await expect(left.stopLeftovers([seen(100)])).rejects.toMatchObject({ status: 409 })
  })

  it('leaves out what an agent that names no pid may still have, and reads no more command lines than that asks', async () => {
    const read: number[][] = []
    const table = [
      proc(100),
      proc(110, { ageMs: 26 * HOUR }),
      proc(50, { ppid: 2, ageMs: 28 * HOUR }),
      proc(60, { ppid: 2, ageMs: 25 * HOUR }),
    ]
    const clis = new Map<number, boolean>([
      [50, true],
      [60, true],
    ])
    fakeMachine(table, '/wt/closed', {
      origins: (pids) => Promise.resolve(new Map(pids.map((pid) => [pid, pid >= 100 ? NAMELESS : AGENT]))),
      clis: (pids) => {
        read.push([...pids].sort((a, b) => a - b))
        return Promise.resolve(
          new Map(
            pids.flatMap((pid) => (clis.has(pid) || pid !== 50 ? [[pid, clis.get(pid) ?? false]] : [])),
          ),
        )
      },
    })
    const list = async () => {
      left.forgetLeftovers()
      return (await left.leftovers()).items.map((i) => i.pid)
    }
    // 100 is older than the CLI, 110 is not. 60 is younger than both: it is not read.
    expect(await list()).toEqual([100])
    expect(read).toEqual([[50, 100, 110]])
    expect((await left.stopLeftovers([seen(110)])).results[0]).toMatchObject({ reason: 'not-leftover' })
    // A command line that cannot be read may be a CLI's.
    clis.delete(50)
    expect(await list()).toEqual([100])
    clis.set(50, false)
    expect(await list()).toEqual([100, 110])
  })

  it('reads no command line when nothing got that far', async () => {
    const clis = vi.fn(() => Promise.resolve(new Map<number, boolean>()))
    fakeMachine([proc(100)], '/wt/closed', { clis, folders: () => Promise.resolve(new Map()) })
    expect((await left.leftovers()).items).toEqual([])
    expect(clis).not.toHaveBeenCalled()
  })

  it('keeps a leftover of which a process ended while it was read', async () => {
    const { state } = fakeMachine([proc(100), proc(101, { ppid: 100 })])
    const { origins } = left.machine.reader!
    left.machine.reader!.origins = (pids) => {
      if (pids.length > 1) state.table = state.table.filter((p) => p.pid !== 101)
      return origins(pids.filter((pid) => state.table.some((p) => p.pid === pid)))
    }
    left.machine.reader!.folders = (pids) =>
      Promise.resolve(
        new Map(pids.filter((pid) => pid !== 101).map((pid) => [pid, { path: '/x', gone: true }])),
      )
    expect((await left.leftovers()).items).toMatchObject([{ pid: 100, processes: 1 }])
  })

  it('leaves out a run the board has going and an agent it resumed', async () => {
    fakeMachine([proc(100), proc(110), proc(120)])
    vi.mocked(runs.activeRuns).mockReturnValue([{ pid: 110 } as ReturnType<typeof runs.activeRuns>[number]])
    const { id } = register('/wt/resumed', { status: 'in_progress' })
    db.insert(schema.ticketResumes)
      .values({ ticketId: id, trigger: 'retry', state: 'running', pid: 120 })
      .run()
    expect((await left.leftovers()).items.map((i) => i.pid)).toEqual([100])
    db.update(schema.ticketResumes)
      .set({ state: 'succeeded' })
      .where(eq(schema.ticketResumes.ticketId, id))
      .run()
    left.forgetLeftovers()
    expect((await left.leftovers()).items.map((i) => i.pid)).toEqual([100, 120])
  })
})

describe('stopping', () => {
  it('signals each process of the tree and nothing else', async () => {
    const { signals } = fakeMachine([proc(100), proc(101, { ppid: 100 }), proc(200)])
    expect(await left.stopLeftovers([seen(100)])).toEqual({
      results: [{ ...seen(100), stopped: true, reason: null }],
    })
    expect(signals).toEqual(['SIGTERM 100', 'SIGTERM 101'])
  })

  it('refuses a pid that is gone, went to another process, or is no leftover any more', async () => {
    const { signals } = fakeMachine([proc(100, { start: 'later' }), proc(110, { terminal: true })])
    const { results } = await left.stopLeftovers([seen(90), seen(100), seen(110)])
    expect(results.map((r) => [r.pid, r.stopped, r.reason])).toEqual([
      [90, false, 'ended'],
      [100, false, 'other-process'],
      [110, false, 'not-leftover'],
    ])
    expect(signals).toEqual([])
  })

  it('says it had ended of one that ended while it was read', async () => {
    const { state } = fakeMachine([proc(100)])
    left.machine.reader!.folders = () => {
      state.table = []
      return Promise.resolve(new Map())
    }
    expect((await left.stopLeftovers([seen(100)])).results[0]).toMatchObject({
      stopped: false,
      reason: 'ended',
    })
  })

  it('refuses what is only part of a leftover', async () => {
    const { signals } = fakeMachine([proc(100), proc(101, { ppid: 100 })])
    const { results } = await left.stopLeftovers([seen(101)])
    expect(results[0]).toMatchObject({ stopped: false, reason: 'not-leftover' })
    expect(signals).toEqual([])
  })

  it('checks the start time again right before each signal', async () => {
    const { signals } = fakeMachine([proc(100), proc(101, { ppid: 100 })])
    // 101 ended and its pid went to another process after the table was read.
    const start = left.machine.start
    left.machine.start = (pid) => (pid === 101 ? 'later' : start(pid))
    await left.stopLeftovers([seen(100)])
    expect(signals).not.toContain('SIGTERM 101')
    expect(signals).not.toContain('SIGKILL 101')
  })

  it('forces what does not end, with what it started meanwhile, and nothing that took a freed pid', async () => {
    const machine = fakeMachine([proc(100), proc(101, { ppid: 100 })])
    const drop = left.machine.signal
    left.machine.signal = (pid, signal) => {
      if (signal === 'SIGKILL') return drop(pid, signal)
      machine.signals.push(`${signal} ${pid}`)
      if (pid !== 101) return
      machine.state.table = [
        proc(100),
        // 101 ended; its pid is another process's now, with a child of its own.
        proc(101, { start: 'later', ppid: 2 }),
        proc(300, { ppid: 101, ageMs: 0 }),
        proc(102, { ppid: 100, ageMs: 0 }),
        proc(103, { ppid: 102, ageMs: 0 }),
        proc(400, { ageMs: 0 }),
      ]
    }
    expect((await left.stopLeftovers([seen(100)])).results[0]).toMatchObject({ stopped: true })
    expect(machine.signals).toEqual([
      'SIGTERM 100',
      'SIGTERM 101',
      'SIGKILL 100',
      'SIGKILL 102',
      'SIGKILL 103',
    ])
  })

  it('takes an orphan its process group left behind as it ended', async () => {
    const machine = fakeMachine([proc(100)])
    const drop = left.machine.signal
    left.machine.signal = (pid, signal) => {
      drop(pid, signal)
      if (pid === 100) machine.state.table.push(proc(102, { group: 100, ageMs: 0 }), proc(103, { ageMs: 0 }))
    }
    expect((await left.stopLeftovers([seen(100)])).results[0]).toMatchObject({ stopped: true })
    expect(machine.signals).toEqual(['SIGTERM 100', 'SIGKILL 102'])
  })

  it('takes one left in a group whose leader had ended, unless something else was in that group', async () => {
    for (const other of [[], [proc(200, { group: 90, ppid: 2 })]]) {
      const machine = fakeMachine([proc(100, { group: 90 }), ...other])
      const drop = left.machine.signal
      left.machine.signal = (pid, signal) => {
        drop(pid, signal)
        if (pid === 100) machine.state.table.push(proc(102, { group: 90, ageMs: 0 }))
      }
      expect((await left.stopLeftovers([seen(100)])).results[0]).toMatchObject({ stopped: true })
      expect(machine.signals).toEqual(other.length ? ['SIGTERM 100'] : ['SIGTERM 100', 'SIGKILL 102'])
    }
  })

  it('says when the board may not signal it, and when it is still there after all', async () => {
    fakeMachine([proc(100)])
    left.machine.signal = () => {
      throw Object.assign(new Error('not permitted'), { code: 'EPERM' })
    }
    expect((await left.stopLeftovers([seen(100)])).results[0]).toMatchObject({
      stopped: false,
      reason: 'not-allowed',
    })
    left.machine.signal = () => {}
    expect((await left.stopLeftovers([seen(100)])).results[0]).toMatchObject({
      stopped: false,
      reason: 'still-running',
    })
  })

  it('stops once for two presses at the same time', async () => {
    const { signals } = fakeMachine([proc(100)])
    const [a, b] = await Promise.all([
      left.stopLeftovers([seen(100)]),
      left.stopLeftovers([seen(100), seen(100)]),
    ])
    expect(a.results[0]).toMatchObject({ stopped: true })
    expect(b.results).toEqual([a.results[0], a.results[0]])
    expect(signals).toEqual(['SIGTERM 100'])
  })
})

describe('through the API', () => {
  let call: (method: string, pathname: string, who: string, body?: unknown) => Promise<Response>
  beforeAll(async () => {
    const { api } = await import('./api')
    const { api: guard } = await import('./http')
    const { callerOf } = await import('./auth')
    const handle = guard(({ request, actor }: { request: Request; actor: string }) =>
      api.handle(request, actor),
    )
    call = async (method, pathname, who, body) => {
      const headers = { 'x-test-actor': who, 'content-type': 'application/json' }
      const request = new Request(`http://localhost${pathname}`, {
        method,
        headers,
        ...(body !== undefined && { body: JSON.stringify(body) }),
      })
      return handle({ request, actor: (await callerOf(request))!.name })
    }
  }, 60_000)

  it('answers the human, and refuses an agent on both routes', async () => {
    const { signals, reads } = fakeMachine([proc(100)])
    for (const who of ['agent:claude', 'orchestrator:claude']) {
      expect((await call('GET', '/api/leftovers', who)).status).toBe(403)
      expect((await call('POST', '/api/leftovers/stop', who, { items: [seen(100)] })).status).toBe(403)
    }
    expect(reads.table).toBe(0)
    const list = await call('GET', '/api/leftovers', 'human:ada')
    expect(await list.json()).toMatchObject({ supported: true, stopOff: null, items: [{ pid: 100 }] })
    const stop = await call('POST', '/api/leftovers/stop', 'human:ada', { items: [seen(100)] })
    expect(await stop.json()).toEqual({ results: [{ ...seen(100), stopped: true, reason: null }] })
    expect(signals).toEqual(['SIGTERM 100'])
  })

  it('refuses a request that names no process as it was listed', async () => {
    const { signals } = fakeMachine([proc(100)])
    for (const items of [
      [],
      [{ pid: 100 }],
      [{ pid: -100, start: 's100' }],
      [{ pid: 1, start: 's1' }],
      'all',
    ])
      expect((await call('POST', '/api/leftovers/stop', 'human:ada', { items })).status).toBe(400)
    expect(signals).toEqual([])
  })

  it('stops nothing on a preview board, and says so in the list', async () => {
    const { signals } = fakeMachine([proc(100)])
    const { deleteOff } = await import('./cleanup')
    vi.mocked(deleteOff).mockReturnValue('this board is a preview')
    try {
      const list = await call('GET', '/api/leftovers', 'human:ada')
      expect(await list.json()).toMatchObject({
        stopOff: expect.stringMatching(/preview/),
        items: [{ pid: 100 }],
      })
      const stop = await call('POST', '/api/leftovers/stop', 'human:ada', { items: [seen(100)] })
      expect(stop.status).toBe(409)
      expect(signals).toEqual([])
    } finally {
      vi.mocked(deleteOff).mockReset().mockReturnValue(null)
    }
  })
})

// Real processes, all of the tests' own: the signals below reach nothing that does not run in this test's folder.
describe.skipIf(process.platform !== 'linux')('on the real machine', () => {
  const spawned = new Set<number>()
  let n = 0

  /** A pid nothing has: of a process that has just ended. */
  const ended = () => spawnSync('true').pid

  /** Starts `script` as a server an agent leaves behind: detached, its parent gone. Answers once it runs. */
  async function leave(script: string, env: Record<string, string> = {}) {
    const home = path.join(tmp, `real-${++n}`)
    const folder = path.join(home, 'wt')
    const pidFile = path.join(home, 'pids')
    fs.mkdirSync(folder, { recursive: true })
    fs.writeFileSync(pidFile, '')
    fs.writeFileSync(
      path.join(folder, 'server.mjs'),
      `import fs from 'node:fs'
       import { spawn } from 'node:child_process'
       const note = () => fs.appendFileSync(${JSON.stringify(pidFile)}, process.pid + '\\n')
       ${script}
       setInterval(() => {}, 1000)
       note()`,
    )
    spawn('sh', ['-c', `"${process.execPath}" server.mjs hunter2 & exit 0`], {
      cwd: folder,
      detached: true,
      stdio: 'ignore',
      env: {
        PATH: process.env.PATH,
        CLAUDECODE: '1',
        CLAUDE_PID: String(ended()),
        ...env,
      } as NodeJS.ProcessEnv,
    })
    const read = () => fs.readFileSync(pidFile, 'utf8').split('\n').filter(Boolean).map(Number)
    const expected = script.includes('spawn(') ? 2 : 1
    await vi.waitFor(() => expect(read()).toHaveLength(expected), { timeout: 20_000 })
    for (const pid of read()) spawned.add(pid)
    // The tree's top is the one the shell started: the oldest.
    const [pid] = read().sort((a, b) => Number(processStart(a)) - Number(processStart(b)))
    return { home, folder, pid: pid!, start: processStart(pid!)!, pids: read() }
  }
  const alive = (pid: number) => {
    const stat = fs.existsSync(`/proc/${pid}/stat`) ? fs.readFileSync(`/proc/${pid}/stat`, 'utf8') : ''
    return !!stat && !/\) Z /.test(stat)
  }
  const IGNORES = `process.on('SIGTERM', () => {})`
  const WITH_CHILD = `${IGNORES}
    if (process.argv[3] !== 'child') spawn(process.execPath, ['server.mjs', 'x', 'child'], { stdio: 'ignore' })`

  beforeEach(() => {
    left.machine.minAgeMs = () => 0
    left.machine.termWaitMs = 1_000
    left.machine.signal = (pid, signal) => {
      const cwd = fs.readlinkSync(`/proc/${pid}/cwd`)
      if (!cwd.startsWith(`${tmp}/`)) throw new Error(`the test would signal ${pid}, which is not its own`)
      process.kill(pid, signal)
    }
  })
  afterEach(() => {
    for (const pid of spawned) if (alive(pid)) process.kill(pid, 'SIGKILL')
    spawned.clear()
  })
  const mine = async (pid: number) => {
    left.forgetLeftovers()
    return (await left.leftovers()).items.find((i) => i.pid === pid)
  }

  it('ends a tree that ignores SIGTERM, its folder deleted', { timeout: 60_000 }, async () => {
    const server = await leave(WITH_CHILD)
    expect(await mine(server.pid)).toBeUndefined()
    fs.rmSync(server.folder, { recursive: true })
    const item = await mine(server.pid)
    expect(item).toMatchObject({
      start: server.start,
      command: `${path.basename(process.execPath)} server.mjs`,
      reason: 'folder-gone',
      ticket: null,
      folder: server.folder,
      processes: 2,
    })
    expect(item!.memory).toBeGreaterThan(1024 ** 2)
    expect(JSON.stringify(item)).not.toContain('hunter2')
    const { results } = await left.stopLeftovers([server])
    expect(results).toEqual([{ pid: server.pid, start: server.start, stopped: true, reason: null }])
    expect(server.pids.map(alive)).toEqual([false, false])
    expect(await mine(server.pid)).toBeUndefined()
    // Pressed again: nothing to stop, and nothing else is.
    expect((await left.stopLeftovers([server])).results[0]).toMatchObject({ stopped: false, reason: 'ended' })
  })

  it('refuses a pid with another start time, and signals nothing', { timeout: 60_000 }, async () => {
    const server = await leave(IGNORES)
    fs.rmSync(server.folder, { recursive: true })
    const signal = vi.fn()
    left.machine.signal = signal
    const { results } = await left.stopLeftovers([{ pid: server.pid, start: `${Number(server.start) - 1}` }])
    expect(results[0]).toMatchObject({ stopped: false, reason: 'other-process' })
    expect(signal).not.toHaveBeenCalled()
    expect(alive(server.pid)).toBe(true)
  })

  it('refuses one whose ticket went back to work since it was listed', { timeout: 60_000 }, async () => {
    const server = await leave(IGNORES)
    const row = register(server.folder)
    expect(await mine(server.pid)).toMatchObject({
      reason: 'ticket-closed',
      ticket: { id: row.id, title: 'Old work' },
    })
    db.update(schema.tickets).set({ status: 'in_progress' }).where(eq(schema.tickets.id, row.id)).run()
    const signal = vi.fn()
    left.machine.signal = signal
    expect((await left.stopLeftovers([server])).results[0]).toMatchObject({
      stopped: false,
      reason: 'not-leftover',
    })
    expect(signal).not.toHaveBeenCalled()
    expect(alive(server.pid)).toBe(true)
  })

  it(
    'does not list an agent at work that a launcher started with its ticket',
    { timeout: 60_000 },
    async () => {
      const dir = path.join(tmp, 'agent')
      fs.mkdirSync(dir)
      fs.writeFileSync(
        path.join(dir, 'claude'),
        `const { spawn } = require('node:child_process')
       const env = { ...process.env, CLAUDECODE: '1', CLAUDE_PID: String(process.pid) }
       const child = spawn('sleep', ['600'], { stdio: 'ignore', env })
       require('node:fs').writeFileSync('pids', process.pid + ' ' + child.pid)`,
      )
      spawn('sh', ['-c', `"${process.execPath}" "$PWD/claude" -p x & exit 0`], {
        cwd: dir,
        detached: true,
        stdio: 'ignore',
        env: { PATH: process.env.PATH, BOARD_TICKET_ID: '1' } as NodeJS.ProcessEnv,
      })
      const file = path.join(dir, 'pids')
      await vi.waitFor(() => expect(fs.readFileSync(file, 'utf8')).toMatch(/\d+ \d+/), { timeout: 20_000 })
      const both = fs.readFileSync(file, 'utf8').split(' ').map(Number)
      for (const pid of both) spawned.add(pid)
      register(dir)
      expect(await mine(both[0]!)).toBeUndefined()
      expect(await left.linuxReader.clis(both)).toEqual(
        new Map([
          [both[0], true],
          [both[1], false],
        ]),
      )
      const signal = vi.fn()
      left.machine.signal = signal
      const { results } = await left.stopLeftovers([{ pid: both[0]!, start: processStart(both[0]!)! }])
      expect(results[0]).toMatchObject({ stopped: false, reason: 'not-leftover' })
      expect(signal).not.toHaveBeenCalled()
    },
  )

  it('does not list one whose agent is alive, nor one no agent started', { timeout: 60_000 }, async () => {
    const owned = await leave(IGNORES, { CLAUDE_PID: String(process.pid) })
    const own = await leave(IGNORES, { CLAUDECODE: '' })
    for (const { folder } of [owned, own]) fs.rmSync(folder, { recursive: true })
    expect(await mine(owned.pid)).toBeUndefined()
    expect(await mine(own.pid)).toBeUndefined()
  })
})
