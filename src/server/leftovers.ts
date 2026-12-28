import { execFile } from 'node:child_process'
import { readdir, readFile, readlink, stat } from 'node:fs/promises'
import path from 'node:path'

import { eq } from 'drizzle-orm'
import { z } from 'zod'

import { db, schema } from '#/db'
import { isClosed } from '#/lib/stages'
import { deleteOff, folderKey } from './cleanup'
import { config, expandPath } from './config'
import { HttpError } from './http'
import { activeRuns } from './runs'
import { processStart } from './runsLeftBehind'
import { kindOf, listStages } from './stages'

/**
 * Leftover processes: what an agent started on this machine and nobody has any more, for the human to stop.
 * `classify` says what is one, from a table of processes and what the board knows of its tickets; a reader for
 * Linux and one for macOS fill the table; `stopLeftovers` checks everything again before it signals anything.
 *
 * What cannot be read is left out: a process is listed only when every rule could be checked and holds.
 */

const HOUR_MS = 3_600_000

export interface LeftoverProcess {
  pid: number
  /** Its start time as the system tells it: with the pid, it names this process and no later one. */
  start: string
  command: string
  reason: 'folder-gone' | 'ticket-closed'
  /** The closed or archived ticket its folder is registered on. */
  ticket: { id: number; title: string; projectId: number; project: string } | null
  folder: string
  startedAt: string
  /** The CPU it and what is under it used since they started, in percent of one core. */
  cpu: number
  /** Their resident memory, in bytes. */
  memory: number
  /** How many processes it is, itself among them. */
  processes: number
}

export interface Leftovers {
  /** Whether this system tells the working folder of a process. */
  supported: boolean
  /** Why this board stops nothing; null when it may. */
  stopOff: string | null
  items: LeftoverProcess[]
}

/** Why a process was not stopped. */
export type LeftoverStopReason =
  | 'ended'
  /** The pid belongs to another process now. */
  | 'other-process'
  | 'not-leftover'
  /** The board's user may not signal it. */
  | 'not-allowed'
  | 'still-running'

export interface LeftoverStop {
  pid: number
  start: string
  stopped: boolean
  reason: LeftoverStopReason | null
}

// --- what is read of a process ---

export interface Proc {
  pid: number
  ppid: number
  /** Its process group. */
  group: number
  /** Its start time as `processStart` gives it: a pid is reused, a pid with its start time is not. */
  start: string
  ageMs: number
  /** Whether it has a controlling terminal. */
  terminal: boolean
  /** The CPU time it used since it started. */
  cpuMs: number
  /** A user's service manager (`systemd --user`), which takes in the orphans of that user's session. */
  manager: boolean
}

/** What the environment of a process says of who started it; nothing else of it is kept. */
export interface Origin {
  /** An agent CLI, or the board for an agent, started it. */
  agent: boolean
  /** The pids of the agents it names. */
  owners: number[]
  /** An agent it has the mark of gives no pid: whose it is, the environment alone does not say. */
  unnamed: boolean
}

export interface Folder {
  path: string
  gone: boolean
}

export interface Reader {
  /** Every process that is alive (a zombie is not). */
  table(): Promise<Proc[]>
  /** Those of these pids whose environment can be read. */
  origins(pids: number[]): Promise<Map<number, Origin>>
  /** Those of these pids whose working folder can be known. */
  folders(pids: number[]): Promise<Map<number, Folder>>
  /**
   * Which of these pids run an agent CLI (`isAgentCli`), without those whose command line cannot be read. The
   * command line itself goes no further.
   */
  clis(pids: number[]): Promise<Map<number, boolean>>
  /** A short command (`shortCommand`) and the resident memory in bytes. */
  about(pids: number[], folder: string): Promise<Map<number, { command: string; memory: number }>>
  /** Which of these processes are still alive, each with the start time it is given with. */
  alive(procs: { pid: number; start: string }[]): Promise<number[]>
  /** Whether a pid the table does not have is another user's process, kept from the board. */
  hidden(pid: number): boolean
}

/**
 * The variables an agent CLI gives what it starts: Claude Code (`CLAUDECODE`), OpenCode (`OPENCODE`) and Codex
 * (`CODEX_THREAD_ID`, and `CODEX_CI` in its long-running shells); and the ticket's number the board, or a
 * launcher, gives the agent it starts, which all that agent starts has too.
 */
const AGENT_KEYS = new Set(['CLAUDECODE', 'OPENCODE', 'CODEX_THREAD_ID', 'CODEX_CI', 'BOARD_TICKET_ID'])
/** The variables that name the agent's own process, by its mark: Claude Code's, and OpenCode 1's (2 and Codex name none). */
const OWNER_KEYS = new Map([
  ['CLAUDE_PID', 'CLAUDECODE'],
  ['OPENCODE_PID', 'OPENCODE'],
])

/** Reads who started a process from its environment's `KEY=value` entries. */
export function originOf(entries: Iterable<string>): Origin {
  const owners: number[] = []
  const marks = new Set<string>()
  const named = new Set<string>()
  for (const entry of entries) {
    const eq = entry.indexOf('=')
    if (eq <= 0 || eq === entry.length - 1) continue
    const key = entry.slice(0, eq)
    if (AGENT_KEYS.has(key)) marks.add(key)
    const mark = OWNER_KEYS.get(key)
    if (mark) {
      const pid = Number(entry.slice(eq + 1))
      if (!Number.isInteger(pid) || pid <= 0) continue
      owners.push(pid)
      named.add(mark)
    }
  }
  const agent = marks.size > 0
  // The ticket's number is no agent of its own: beside one that is named it adds nothing.
  if (named.size) marks.delete('BOARD_TICKET_ID')
  return { agent, owners, unnamed: [...marks].some((mark) => !named.has(mark)) }
}

// --- the command, short ---

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'fish', 'ksh'])
const INTERPRETERS = new Set([...SHELLS, 'node', 'nodejs', 'bun', 'deno', 'python', 'ruby', 'perl'])
/** Options followed by a value of their own, which is not the script, by interpreter. */
const JS_VALUED = new Set(['-r', '--require', '--import', '--loader', '-C', '--conditions', '--env-file'])
const VALUED: Record<string, Set<string>> = {
  node: JS_VALUED,
  nodejs: JS_VALUED,
  bun: JS_VALUED,
  python: new Set(['-W', '-X']),
  ruby: new Set(['-r', '-I', '-C']),
  perl: new Set(['-I']),
  bash: new Set(['-o', '-O', '--rcfile', '--init-file']),
}
/** A word that reads as a script's file wherever it is. */
const SCRIPT = /^[\w@+.,/~ -]+\.([cm]?[jt]sx?|py|rb|pl|sh|bash|zsh|fish)$/
const COMMAND_MAX = 120

/** Whether an interpreter's option says there is no script: `node -e`, `bash -lc`, `python -` (its input). */
const scriptless = (program: string, option: string) =>
  option === '-' ||
  /^--(eval|print)\b/.test(option) ||
  (/^-[a-zA-Z]+$/.test(option) &&
    (SHELLS.has(program) ? /[cs]/ : program === 'python' ? /c/ : /[eEp]/).test(option))

/** The first word's own name: a program that sets its title has it as one argument ("npm run dev"). */
const programOf = (argv: string[]) =>
  path.posix.basename((argv[0] ?? '').trim().split(/\s+/)[0]!).replace(/^-/, '')
/** The interpreter a program is, without its version. */
const kindOfProgram = (program: string) => program.replace(/[\d.]+$/, '')

/**
 * The words of an interpreter's command line that can be its script, in order. The first is, when `sure`; after
 * an option this does not know it may be that option's value, and nothing later is sure either.
 */
function* scriptWords(kind: string, argv: string[]): Generator<{ word: string; sure: boolean }> {
  let sure = true
  let first = true
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i]!
    if (kind === 'python' && arg === '-m') {
      // After a word that may be the script it is an argument of that one.
      const module = argv[i + 1] ?? ''
      if (first && /^[\w.]+$/.test(module)) yield { word: module, sure: true }
      return
    }
    if (scriptless(kind, arg)) return
    if (VALUED[kind]?.has(arg)) i++
    else if (arg.startsWith('-')) sure &&= arg.includes('=')
    else if (!((kind === 'bun' || kind === 'deno') && arg === 'run')) {
      first = false
      yield { word: arg, sure }
    }
  }
}

/** The file of an address a script is run from (Deno): the rest of it, a user or a query, may hold a secret. */
const addressFile = (address: string) => {
  const url = URL.canParse(address) ? new URL(address) : null
  return url && /^(https?|file):$/.test(url.protocol) ? path.posix.basename(url.pathname) : ''
}

/**
 * The program and, for an interpreter, its script: never the rest of the command line, whose arguments can hold
 * secrets. A script in `folder` is shown from there, one elsewhere by its name.
 */
export function shortCommand(argv: string[], folder: string): string {
  const program = programOf(argv)
  const kind = kindOfProgram(program)
  if (!INTERPRETERS.has(kind)) return program.slice(0, COMMAND_MAX)
  let script = ''
  for (const { word, sure } of scriptWords(kind, argv)) {
    if (!sure && !SCRIPT.test(word)) continue
    const file = /^[a-z][a-z\d+.-]*:/i.test(word) ? addressFile(word) : word
    const inside = path.posix.isAbsolute(file) ? path.posix.relative(folder, file) : file
    script = inside.startsWith('../') ? path.posix.basename(file) : inside
    break
  }
  return `${program} ${script}`.trim().slice(0, COMMAND_MAX)
}

/** The agent CLIs by name; npm's opencode keeps its binary with a dot. */
const CLIS = new Set(['claude', 'codex', 'opencode', '.opencode'])
/** Where Claude Code's own installer keeps a version: the file is named after it. */
const VERSIONED = /\/claude\/versions\/[^/]+$/
/** The CLIs' npm packages. */
const PACKAGES = /(^|\/)(@anthropic-ai\/claude-code|@openai\/codex|opencode-ai)\//
const cliFile = (file: string) =>
  CLIS.has(path.posix.basename(file)) || PACKAGES.test(file) || VERSIONED.test(file)

/**
 * Whether a command line is an agent CLI's: its program is one, or the script its interpreter runs. `split`: the
 * arguments were cut at every space (ps), so a path may be in pieces and each word is looked at.
 */
export function isAgentCli(argv: string[], split = false): boolean {
  const title = (argv[0] ?? '').trim()
  // A title has its arguments after the first word; a path may have spaces of its own.
  if (CLIS.has(programOf(argv)) || CLIS.has(path.posix.basename(title)) || VERSIONED.test(title)) return true
  const kind = [programOf(argv), path.posix.basename(title)]
    .map(kindOfProgram)
    .find((k) => INTERPRETERS.has(k))
  if (!kind) return false
  for (const { word, sure } of scriptWords(kind, argv)) {
    if (cliFile(word)) return true
    if (!split && (sure || SCRIPT.test(word))) return false
  }
  return false
}

// --- Linux: /proc ---

/** Clock ticks per second in /proc's times (USER_HZ, 100 on the Linux builds Node runs on). */
const USER_HZ = 100

/** One process of /proc/<pid>/stat; null for one that is dead already (a zombie). */
export function parseStat(text: string, uptimeSec: number): (Proc & { name: string }) | null {
  // The name, in brackets, may itself hold spaces and brackets: the fields start after its last one.
  const open = text.indexOf('(')
  const close = text.lastIndexOf(')')
  const fields = text
    .slice(close + 2)
    .trim()
    .split(' ')
  if (open < 0 || close < 0 || fields.length < 20) return null
  if (/^[ZXx]/.test(fields[0]!)) return null
  return {
    pid: Number(text.slice(0, open)),
    name: text.slice(open + 1, close),
    ppid: Number(fields[1]),
    group: Number(fields[2]),
    terminal: fields[4] !== '0',
    cpuMs: ((Number(fields[11]) + Number(fields[12])) / USER_HZ) * 1000,
    start: fields[19]!,
    ageMs: Math.max(0, (uptimeSec - Number(fields[19]) / USER_HZ) * 1000),
    manager: false,
  }
}

const DELETED = ' (deleted)'

/** Whether nothing is at `p`; null when that cannot be told (a folder above it that may not be read). */
async function missing(p: string): Promise<boolean | null> {
  try {
    await stat(p)
    return false
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    return code === 'ENOENT' || code === 'ENOTDIR' ? true : null
  }
}

/**
 * The folder a /proc/<pid>/cwd link names. The kernel ends the path of a deleted one in " (deleted)", as a
 * folder's own name may; one made again at the same path is not gone.
 */
export async function linuxFolder(link: string): Promise<Folder | null> {
  if (!path.isAbsolute(link)) return null
  if (!link.endsWith(DELETED) || (await missing(link)) === false) return { path: link, gone: false }
  const at = link.slice(0, -DELETED.length)
  const gone = await missing(at)
  return gone === null ? null : { path: at, gone }
}

/** What reading a process answers when it ended meanwhile or is another user's. */
const UNREADABLE = new Set(['ENOENT', 'ESRCH', 'EACCES', 'EPERM'])

/**
 * Runs `work` over the pids a few at a time, without those it cannot read. Any other failure (no file handle
 * left) fails the whole read: a table with holes would show a process as one nobody has.
 */
async function eachPid<T>(pids: number[], work: (pid: number) => Promise<T | null>): Promise<Map<number, T>> {
  const out = new Map<number, T>()
  const queue = [...pids]
  const next = async () => {
    for (let pid = queue.pop(); pid !== undefined; pid = queue.pop()) {
      const value = await work(pid).catch((err: NodeJS.ErrnoException) => {
        if (UNREADABLE.has(err.code ?? '')) return null
        throw err
      })
      if (value !== null) out.set(pid, value)
    }
  }
  await Promise.all(Array.from({ length: 16 }, next))
  return out
}

const procFile = (pid: number, name: string) => readFile(`/proc/${pid}/${name}`, 'utf8')
const words = (text: string) => text.split('\0').filter(Boolean)

const linuxProc = async (pid: number, uptimeSec: number) => {
  const proc = parseStat(await procFile(pid, 'stat'), uptimeSec)
  if (!proc) return null
  const { name, ...rest } = proc
  // pid 1 is systemd too, without --user.
  if (name === 'systemd') rest.manager = words(await procFile(pid, 'cmdline')).includes('--user')
  return rest
}

/** Whether /proc/<pid>/stat is a kernel thread's: PF_KTHREAD in its flags. */
const kernelThread = (stat: string) =>
  (Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[6]) & 0x200000) !== 0

const uptime = async () => Number((await readFile('/proc/uptime', 'utf8')).split(' ')[0])

/** Whether this machine has a process of that pid that the board may not signal. */
function anotherUsers(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return false
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

export const linuxReader: Reader = {
  hidden: anotherUsers,
  async table() {
    const seconds = await uptime()
    const pids = (await readdir('/proc')).filter((name) => /^\d+$/.test(name)).map(Number)
    return [...(await eachPid(pids, (pid) => linuxProc(pid, seconds))).values()]
  },
  origins: (pids) => eachPid(pids, async (pid) => originOf(words(await procFile(pid, 'environ')))),
  folders: (pids) => eachPid(pids, async (pid) => linuxFolder(await readlink(`/proc/${pid}/cwd`))),
  clis: (pids) =>
    eachPid(pids, async (pid) => {
      const argv = words(await procFile(pid, 'cmdline'))
      if (argv.length) return isAgentCli(argv)
      // The kernel's own threads have none; of any other process it is not known.
      return kernelThread(await procFile(pid, 'stat')) ? false : null
    }),
  about: (pids, folder) =>
    eachPid(pids, async (pid) => {
      const rss = /^VmRSS:\s+(\d+) kB$/m.exec(await procFile(pid, 'status'))
      return {
        command: shortCommand(words(await procFile(pid, 'cmdline')), folder),
        memory: Number(rss?.[1] ?? 0) * 1024,
      }
    }),
  async alive(procs) {
    const seconds = await uptime()
    const now = await eachPid(
      procs.map((p) => p.pid),
      (pid) => linuxProc(pid, seconds),
    )
    return procs.filter((p) => now.get(p.pid)?.start === p.start).map((p) => p.pid)
  },
}

// --- macOS: ps and lsof ---

/** `[[dd-]hh:]mm:ss[.cc]`, a time as ps prints it, in milliseconds. */
export function parseTime(text: string): number {
  const [days, rest] = text.includes('-') ? (text.split('-') as [string, string]) : ['0', text]
  const seconds = rest.split(':').reduce((sum, part) => sum * 60 + Number(part), 0)
  return (Number(days) * 86_400 + seconds) * 1000
}

/** The columns `parsePs` reads. One `-o` each: ps on macOS takes all that follows a `=` for that column's title. */
const PS_COLUMNS = ['pid', 'ppid', 'pgid', 'lstart', 'tty', 'time', 'stat'].flatMap((c) => ['-o', `${c}=`])
const PS_LINE =
  /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\w{3} \w{3} [ \d]\d \d\d:\d\d:\d\d \d{4})\s+(\S+)\s+([\d:.-]+)\s+(\S+)/

/** The processes of `ps` with PS_COLUMNS; a zombie, and a line that does not read as one, is left out. */
export function parsePs(text: string, now: number): Proc[] {
  const out: Proc[] = []
  for (const line of text.split('\n')) {
    const m = PS_LINE.exec(line)
    if (!m) continue
    const [, pid, ppid, group, start, tty, time, state] = m as unknown as string[]
    const startedAt = Date.parse(start!)
    if (state!.startsWith('Z') || Number.isNaN(startedAt)) continue
    out.push({
      pid: Number(pid),
      ppid: Number(ppid),
      group: Number(group),
      start: start!,
      ageMs: Math.max(0, now - startedAt),
      terminal: !/^(\?\??|-)$/.test(tty!),
      cpuMs: parseTime(time!),
      manager: false,
    })
  }
  return out
}

/** `<pid> <the rest>` per line, as ps prints a pid beside one other column. */
export function parsePidLines(text: string): Map<number, string> {
  const out = new Map<number, string>()
  for (const line of text.split('\n')) {
    const m = /^\s*(\d+)\s(.*)$/.exec(line)
    if (m) out.set(Number(m[1]), m[2]!.trim())
  }
  return out
}

/** The working folder per pid of `lsof -d cwd -F pn`; one lsof could not name in full is left out. */
export function parseLsof(text: string): Map<number, string> {
  const out = new Map<number, string>()
  let pid = 0
  for (const line of text.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1))
    // lsof writes what it could not read after the path, in brackets, and a character it cannot print as \x..
    else if (pid && line.startsWith('n/') && !/ \([^)]*\)$|\\/.test(line)) out.set(pid, line.slice(1))
  }
  return out
}

/** What a program prints, in the C locale; an exit code of its own is no failure (ps and lsof: a pid is gone). */
const output = (file: string, args: string[]) =>
  new Promise<string>((resolve, reject) => {
    const options = { env: { ...process.env, LC_ALL: 'C' }, timeout: 10_000, maxBuffer: 64 * 1024 ** 2 }
    execFile(file, args, options, (err, stdout) =>
      err && typeof err.code !== 'number' ? reject(err) : resolve(stdout),
    )
  })

/** The reader for macOS, from what `run` prints of ps and lsof and what `hidden` says of a pid. */
export function macReader(run: typeof output, hidden: Reader['hidden']): Reader {
  const psOf = async (pids: number[], ...options: string[]) =>
    pids.length
      ? parsePidLines(await run('ps', [...options, '-p', pids.join(',')]))
      : new Map<number, string>()
  return {
    hidden,
    table: async () => parsePs(await run('ps', ['-ax', ...PS_COLUMNS]), Date.now()),
    async origins(pids) {
      // -E prints the environment after the command: only its KEY=value words are looked at.
      const lines = await psOf(pids, '-ww', '-E', '-o', 'pid=', '-o', 'command=')
      return new Map([...lines].map(([pid, line]) => [pid, originOf(line.split(' '))]))
    },
    async folders(pids) {
      if (!pids.length) return new Map()
      const args = ['-a', '-w', '-n', '-P', '-d', 'cwd', '-p', pids.join(','), '-F', 'pn']
      const named = parseLsof(await run('/usr/sbin/lsof', args))
      return eachPid([...named.keys()], async (pid) => {
        const gone = await missing(named.get(pid)!)
        return gone === null ? null : { path: named.get(pid)!, gone }
      })
    },
    async clis(pids) {
      const commands = await psOf(pids, '-ww', '-o', 'pid=', '-o', 'command=')
      // The program alone: where it ends in the line before cannot be told when its path has a space.
      const programs = await psOf(pids, '-ww', '-o', 'pid=', '-o', 'comm=')
      const out = new Map<number, boolean>()
      for (const [pid, line] of commands) {
        const program = programs.get(pid)
        // In brackets: a program whose arguments ps may not read.
        if (!line || !program || /^\(.*\)$/.test(line)) continue
        const rest = line.startsWith(program) ? line.slice(program.length) : line
        out.set(pid, isAgentCli([program, ...rest.split(' ').filter(Boolean)], true))
      }
      return out
    },
    async about(pids, folder) {
      const commands = await psOf(pids, '-ww', '-o', 'pid=', '-o', 'command=')
      const memory = await psOf(pids, '-o', 'pid=', '-o', 'rss=')
      return new Map(
        [...commands].map(([pid, line]) => [
          pid,
          { command: shortCommand(line.split(' '), folder), memory: Number(memory.get(pid) ?? 0) * 1024 },
        ]),
      )
    },
    async alive(procs) {
      if (!procs.length) return []
      const args = [...PS_COLUMNS, '-p', procs.map((p) => p.pid).join(',')]
      const now = new Map(parsePs(await run('ps', args), Date.now()).map((p) => [p.pid, p.start]))
      return procs.filter((p) => now.get(p.pid) === p.start).map((p) => p.pid)
    },
  }
}

/** Null where a process's working folder cannot be known (Windows): the board then lists nothing. */
export const readerFor = (platform: NodeJS.Platform): Reader | null =>
  platform === 'linux' ? linuxReader : platform === 'darwin' ? macReader(output, anotherUsers) : null

// --- what is a leftover ---

export interface Registered {
  /** The folders of tickets still in work, by `folderKey`. */
  working: string[]
  /** The worktrees of closed and archived tickets. */
  closed: { key: string; ticket: NonNullable<LeftoverProcess['ticket']> }[]
}

export interface Rules {
  /** The board's own process. */
  self: number
  minAgeMs: number
  /** The processes the board started and still has: its runs and the agents it resumed. */
  held: Set<number>
  /** The reader's (`Reader`). */
  hidden: Reader['hidden']
}

/** A process nobody has any more, with everything under it. */
interface Tree {
  top: Proc
  /** The whole tree, the top first. */
  all: Proc[]
}

export interface Found extends Tree {
  reason: LeftoverProcess['reason']
  ticket: LeftoverProcess['ticket']
  folder: string
}

const inside = (key: string, folder: string) => key === folder || key.startsWith(`${folder}/`)

/**
 * The rules the table alone answers: the topmost processes whose parent is init (or the user's service manager:
 * any other parent, a container's or a supervisor's, still has them), old enough, with no terminal anywhere in
 * the tree, and neither the board's own tree nor one that holds a process the board started.
 */
export function orphanTrees(procs: Proc[], rules: Rules): Tree[] {
  const children = new Map<number, Proc[]>()
  for (const p of procs) children.set(p.ppid, [...(children.get(p.ppid) ?? []), p])
  const nobody = new Set([1, ...procs.filter((p) => p.manager).map((p) => p.pid)])
  // The board as a container's init, or run by one: what it takes in is its own.
  nobody.delete(rules.self)
  const trees: Tree[] = []
  for (const top of procs) {
    if (!nobody.has(top.ppid) || nobody.has(top.pid) || top.ageMs < rules.minAgeMs) continue
    const all = [top]
    for (let i = 0; i < all.length; i++) all.push(...(children.get(all[i]!.pid) ?? []))
    if (all.some((p) => p.terminal || p.pid === rules.self || rules.held.has(p.pid))) continue
    trees.push({ top, all })
  }
  return trees
}

/**
 * Whether an agent started the tree and every agent it names, outside the tree itself, is gone. Of one that is
 * not named, `agentGone` tells.
 */
export function abandoned(tree: Tree, procs: Map<number, Proc>, origins: Map<number, Origin>, rules: Rules) {
  if (!origins.get(tree.top.pid)?.agent) return false
  const own = new Set(tree.all.map((p) => p.pid))
  return tree.all.every((p) => {
    const origin = origins.get(p.pid)
    if (!origin) return false
    return origin.owners.every((pid) => {
      if (own.has(pid)) return true
      const owner = procs.get(pid)
      // A pid that went to a process younger than the one it is to have started is not that agent's any more.
      return owner ? owner.ageMs < p.ageMs : !rules.hidden(pid)
    })
  })
}

/**
 * Whether no agent can still have the tree, by what the processes run (`clis`, where a process it does not have
 * may be an agent CLI). An agent CLI is no leftover, nor is a tree that holds one: it may be at work, also when
 * another agent, gone since, started it. And where an agent is not named, any CLI that is older may be the one;
 * a younger one cannot have started it.
 */
export function agentGone(
  tree: Tree,
  procs: Proc[],
  origins: Map<number, Origin>,
  clis: Map<number, boolean>,
): boolean {
  const cli = (p: Proc) => clis.get(p.pid) !== false
  return tree.all.every(
    (p) => !cli(p) && !(origins.get(p.pid)?.unnamed && procs.some((q) => q.ageMs >= p.ageMs && cli(q))),
  )
}

/**
 * What is left over by the rules on its environment, folder and age; `agentGone` has the last word. Pure: what it
 * needs of the machine is handed in.
 */
export function classify(input: {
  procs: Proc[]
  origins: Map<number, Origin>
  folders: Map<number, Folder>
  registered: Registered
  rules: Rules
  /** Those of the table that ended while the rest was read: they say nothing against their tree. */
  ended?: Set<number>
  key?: (folder: string) => string
}): Found[] {
  const { procs, origins, folders, registered, rules, ended = new Set(), key = folderKey } = input
  const there = (p: Proc) => !ended.has(p.pid)
  const byPid = new Map(procs.filter(there).map((p) => [p.pid, p]))
  const found: Found[] = []
  for (const { top, all } of orphanTrees(procs, rules)) {
    if (!there(top)) continue
    const tree: Tree = { top, all: all.filter(there) }
    if (!abandoned(tree, byPid, origins, rules)) continue
    const at = tree.all.map((p) => folders.get(p.pid))
    if (at.some((f) => !f || registered.working.some((w) => inside(key(f.path), w)))) continue
    const { path: folder, gone } = at[0]!
    const topKey = key(folder)
    // The nearest worktree around it, when one is registered inside another.
    const ticket =
      registered.closed
        .filter((c) => inside(topKey, c.key))
        .sort((a, b) => b.key.length - a.key.length || b.ticket.id - a.ticket.id)[0]?.ticket ?? null
    if (!gone && !ticket) continue
    found.push({ ...tree, reason: gone ? 'folder-gone' : 'ticket-closed', ticket, folder })
  }
  return found
}

/**
 * The folders registered on tickets. A closed ticket's workspace that is a project's own checkout, or holds one,
 * is no worktree of that ticket: whatever runs there may be the project's.
 */
export function registeredFolders(): Registered {
  const rows = db
    .select({
      path: schema.workspaces.path,
      id: schema.tickets.id,
      title: schema.tickets.title,
      status: schema.tickets.status,
      archivedAt: schema.tickets.archivedAt,
      projectId: schema.tickets.projectId,
      project: schema.projects.name,
    })
    .from(schema.workspaces)
    .innerJoin(schema.tickets, eq(schema.tickets.id, schema.workspaces.ticketId))
    .innerJoin(schema.projects, eq(schema.projects.id, schema.tickets.projectId))
    .all()
  const keyOf = (p: string) => (/^[~/]/.test(p.trim()) ? folderKey(expandPath(p.trim())) : '')
  const checkouts = db
    .select({ path: schema.repos.repoPath })
    .from(schema.repos)
    .all()
    .map((r) => keyOf(r.path))
  const stages = new Map<number, ReturnType<typeof listStages>>()
  const out: Registered = { working: [], closed: [] }
  for (const { path: folder, status, archivedAt, ...ticket } of rows) {
    const key = keyOf(folder)
    if (!key) continue
    if (!stages.has(ticket.projectId)) stages.set(ticket.projectId, listStages(ticket.projectId))
    if (!archivedAt && !isClosed(kindOf(stages.get(ticket.projectId)!, status))) out.working.push(key)
    else if (!checkouts.some((c) => c && inside(c, key))) out.closed.push({ key, ticket })
  }
  return out
}

const resumedPids = () =>
  db
    .select({ pid: schema.ticketResumes.pid })
    .from(schema.ticketResumes)
    .where(eq(schema.ticketResumes.state, 'running'))
    .all()

/** The machine as the board reads and signals it. The tests swap these. */
export const machine = {
  reader: readerFor(process.platform),
  minAgeMs: () => config.leftoverHours * HOUR_MS,
  now: () => Date.now(),
  start: processStart,
  signal: (pid: number, signal: NodeJS.Signals) => void process.kill(pid, signal),
  /** How long a process has to end by itself after SIGTERM, and how long SIGKILL is given to show. */
  termWaitMs: 5_000,
  killWaitMs: 2_000,
}

/** Those of these processes that have ended since the table was read. */
async function endedOf(reader: Reader, procs: Proc[]): Promise<Set<number>> {
  const alive = new Set(procs.length ? await reader.alive(procs) : [])
  return new Set(procs.map((p) => p.pid).filter((pid) => !alive.has(pid)))
}

/** What the processes run, as far as `agentGone` needs it for these trees. */
async function clisFor(reader: Reader, found: Found[], procs: Proc[], origins: Map<number, Origin>) {
  const own = new Set(found.flatMap((f) => f.all))
  const unnamed = [...own].filter((p) => origins.get(p.pid)?.unnamed).map((p) => p.ageMs)
  const youngest = Math.min(...unnamed)
  const asked = procs.filter((p) => own.has(p) || p.ageMs >= youngest)
  const clis = await reader.clis(asked.map((p) => p.pid))
  // One that ended meanwhile has nothing any more.
  const ended = await endedOf(
    reader,
    asked.filter((p) => !clis.has(p.pid)),
  )
  for (const pid of ended) clis.set(pid, false)
  return clis
}

/** Reads the machine and says what is left over now, with the table it was found in. */
async function look(reader: Reader): Promise<{ found: Found[]; procs: Proc[] }> {
  const procs = await reader.table()
  const held = [...activeRuns(), ...resumedPids()].flatMap((r) => (r.pid ? [r.pid] : []))
  const rules: Rules = {
    self: process.pid,
    minAgeMs: machine.minAgeMs(),
    held: new Set(held),
    hidden: (pid) => reader.hidden(pid),
  }
  const trees = orphanTrees(procs, rules)
  // The environment of the tops first: nothing more is read of what no agent started.
  const origins = await reader.origins(trees.map((t) => t.top.pid))
  const pids = trees.filter((t) => origins.get(t.top.pid)?.agent).flatMap((t) => t.all.map((p) => p.pid))
  if (!pids.length) return { found: [], procs }
  for (const [pid, origin] of await reader.origins(pids)) origins.set(pid, origin)
  const folders = await reader.folders(pids)
  const read = new Set(pids)
  const ended = await endedOf(
    reader,
    procs.filter((p) => read.has(p.pid) && !(origins.has(p.pid) && folders.has(p.pid))),
  )
  const there = procs.filter((p) => !ended.has(p.pid))
  const maybe = classify({ procs, origins, folders, registered: registeredFolders(), rules, ended })
  if (!maybe.length) return { found: [], procs: there }
  // The command lines last, and only for what has passed every other rule.
  const clis = await clisFor(reader, maybe, there, origins)
  return { found: maybe.filter((tree) => agentGone(tree, there, origins, clis)), procs: there }
}

async function describe(reader: Reader, f: Found): Promise<LeftoverProcess> {
  const about = await reader.about(
    f.all.map((p) => p.pid),
    f.folder,
  )
  const cpu = f.all.reduce((sum, p) => sum + (p.ageMs > 0 ? p.cpuMs / p.ageMs : 0), 0) * 100
  return {
    pid: f.top.pid,
    start: f.top.start,
    command: about.get(f.top.pid)?.command ?? '',
    reason: f.reason,
    ticket: f.ticket,
    folder: f.folder,
    startedAt: new Date(machine.now() - f.top.ageMs).toISOString(),
    cpu: Math.round(cpu * 10) / 10,
    memory: [...about.values()].reduce((sum, a) => sum + a.memory, 0),
    processes: f.all.length,
  }
}

// --- the list ---

/** How long a list is kept: several pages asking at once read the machine once. */
const KEEP_MS = 5_000
let kept: { readAt: number | null; items: Promise<LeftoverProcess[]> } | null = null

/** Forgets the list kept, so the next read is of the machine as it is then. */
export const forgetLeftovers = () => {
  kept = null
}

function listed(reader: Reader): Promise<LeftoverProcess[]> {
  // One still being read is shared however long it takes; one read is good for KEEP_MS from then.
  if (kept && (kept.readAt === null || Math.abs(machine.now() - kept.readAt) < KEEP_MS)) return kept.items
  const items = look(reader).then(async ({ found }) => {
    // The oldest first: an order that stays as the list is read again, so no row moves under the pointer.
    const oldest = [...found].sort((x, y) => y.top.ageMs - x.top.ageMs || x.top.pid - y.top.pid)
    const all = await Promise.all(oldest.map((f) => describe(reader, f)))
    // One that ended while it was read has no command any more.
    return all.filter((item) => item.command)
  })
  const mine: NonNullable<typeof kept> = { readAt: null, items }
  kept = mine
  items.then(
    () => {
      mine.readAt = machine.now()
    },
    () => {
      if (kept === mine) kept = null
    },
  )
  return items
}

/**
 * Why this board stops nothing: a preview runs on a copy of the live data, so it cannot know the tickets now in
 * work, and the processes are the machine's real ones.
 */
const stopOff = () =>
  deleteOff() ? 'this board is a preview on a copy of the live data: stop it from the live board' : null

export async function leftovers(): Promise<Leftovers> {
  const { reader } = machine
  return { supported: !!reader, stopOff: stopOff(), items: reader ? await listed(reader) : [] }
}

// --- the stop ---

export const StopItems = z.object({
  items: z
    .array(z.object({ pid: z.number().int().min(2), start: z.string().min(1).max(60) }))
    .min(1)
    .max(1000),
})
type Id = { pid: number; start: string }
const idOf = (p: Id) => `${p.pid}:${p.start}`
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** The stops under way, by process: a second press gets the first one's answer. */
const stopping = new Map<string, Promise<LeftoverStop>>()

/**
 * Stops leftovers, each only when it is still the process that was seen (its pid and start time) and still a
 * leftover by every rule, on a fresh read of the machine. Answers for each whether it stopped, or why not.
 */
export async function stopLeftovers(items: Id[]): Promise<{ results: LeftoverStop[] }> {
  const off = stopOff()
  if (off) throw new HttpError(409, off)
  const { reader } = machine
  if (!reader) throw new HttpError(409, 'the board cannot tell leftover processes on this system')
  let fresh: ReturnType<typeof look> | null = null
  const results = items.map((item) => {
    const key = idOf(item)
    let stop = stopping.get(key)
    if (!stop) {
      stop = stopOne(reader, item, (fresh ??= look(reader))).finally(() => stopping.delete(key))
      stopping.set(key, stop)
    }
    return stop
  })
  try {
    return { results: await Promise.all(results) }
  } finally {
    forgetLeftovers()
  }
}

async function stopOne(reader: Reader, item: Id, fresh: ReturnType<typeof look>): Promise<LeftoverStop> {
  const { found, procs } = await fresh
  const answer = (reason: LeftoverStopReason | null): LeftoverStop => ({
    pid: item.pid,
    start: item.start,
    stopped: reason === null,
    reason,
  })
  const now = procs.find((p) => p.pid === item.pid)
  if (!now) return answer('ended')
  if (now.start !== item.start) return answer('other-process')
  const tree = found.find((f) => f.top.pid === item.pid)
  if (!tree) return answer((await reader.alive([now])).length ? 'not-leftover' : 'ended')
  return answer(await stopTree(reader, tree, procs))
}

/** Ends every process of the tree; null once none is left, else why some are. `atPress`: all that ran at the press. */
async function stopTree(reader: Reader, tree: Tree, atPress: Proc[]): Promise<LeftoverStopReason | null> {
  const known = new Map(tree.all.map((p) => [p.pid, p.start]))
  const before = new Set(atPress.map(idOf))
  // The groups its processes are in: often led by a shell that has ended (`server &`), so no process has the number.
  // One that something outside the tree is in too says nothing of whose a new process is.
  const shared = new Set(atPress.filter((p) => !known.has(p.pid)).map((p) => p.group))
  const groups = new Set(tree.all.map((p) => p.group).filter((group) => !shared.has(group)))
  const ids = () => [...known].map(([pid, start]) => ({ pid, start }))
  let denied = false
  /** Signals what is still the same process, checked right before each; says whether any took it. */
  const send = (signal: NodeJS.Signals) => {
    let taken = false
    for (const { pid, start } of ids()) {
      if (machine.start(pid) !== start) continue
      try {
        machine.signal(pid, signal)
        taken = true
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'EPERM') denied = true
      }
    }
    return taken
  }
  const gone = async (ms: number) => {
    const until = performance.now() + ms
    while ((await reader.alive(ids())).length) {
      if (performance.now() >= until) return
      await sleep(100)
    }
  }

  if (!send('SIGTERM') && denied) return 'not-allowed'
  await gone(machine.termWaitMs)
  // What it started meanwhile goes too. A few rounds: one of those may start another before it ends.
  for (let round = 0; round < 3; round++) {
    const procs = await reader.table()
    for (const p of await startedSince(reader, procs, known, groups, before)) known.set(p.pid, p.start)
    if (!procs.some((p) => known.get(p.pid) === p.start)) return null
    send('SIGKILL')
    await gone(machine.killWaitMs)
  }
  if (!(await reader.alive(ids())).length) return null
  return denied ? 'not-allowed' : 'still-running'
}

/**
 * What the known processes started since the press: a child of one that is alive, or an orphan of a process
 * group of theirs with an agent's mark. A pid or a group whose number went to another process meanwhile ties nothing.
 */
async function startedSince(
  reader: Reader,
  procs: Proc[],
  known: Map<number, string>,
  groups: Set<number>,
  before: Set<string>,
) {
  const byPid = new Map(procs.map((p) => [p.pid, p]))
  const fresh = procs.filter((p) => !before.has(idOf(p)) && !p.terminal && p.pid !== process.pid)
  const mine = new Set(
    [...known].filter(([pid, start]) => byPid.get(pid)?.start === start).map(([pid]) => pid),
  )
  const children: Proc[] = []
  for (let found = true; found; ) {
    const next = fresh.filter((p) => mine.has(p.ppid) && !mine.has(p.pid))
    for (const p of next) mine.add(p.pid)
    children.push(...next)
    found = next.length > 0
  }
  const theirs = (group: number) => (known.has(group) || groups.has(group)) && !byPid.has(group)
  const orphans = fresh.filter((p) => !mine.has(p.pid) && theirs(p.group))
  const origins = await reader.origins(orphans.map((p) => p.pid))
  return [...children, ...orphans.filter((p) => origins.get(p.pid)?.agent)]
}
