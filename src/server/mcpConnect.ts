import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import type { AgentClient } from '#/lib/constants'
import { config } from './config'
import { runClaudeCommand } from './claude'
import { parseJsonc } from './opencodeConfig'
import { mintAgentToken } from './tokens'

/**
 * Registers the board's MCP server with the agent CLI the Connect an agent page picked, on this machine, the
 * way that CLI keeps its MCP servers: Claude Code through its own `claude mcp add` (user scope), Codex through
 * `[mcp_servers.board]` in its config.toml, and OpenCode through `mcp.board` in its global opencode.json. Every
 * one of them carries the Bearer token of an agent token the board mints for it, named `name` (the page's name
 * field). Nothing changes when the server is already registered at that address; an entry named board at
 * another address is left alone and reported, so the person removes it themselves.
 *
 * Every answer is the same shape: connected (written now), already (there already, nothing minted), or failed
 * with why and what to do next. The token is never in an answer or a log: a reason that could carry it is cut.
 */

export type McpConnectStatus = 'connected' | 'already' | 'failed'

export interface McpConnectResult {
  status: McpConnectStatus
  at: string
  /** Why it failed, and what to do; never the token. */
  reason?: string
  /** Where the entry is, for the CLIs that keep it in a file on this machine. */
  file?: string
}

/** What the board's entry is in this CLI's setup: none, one at this address, or one at another address. */
export type McpEntry = 'connected' | 'other' | 'none'

/** The state of a CLI's MCP setup on this machine, read without changing anything. */
export interface McpStatus {
  client: AgentClient
  at: string
  /** Whether the CLI starts here: found, missing (not installed), or unknown (it did not answer). */
  cli: 'found' | 'missing' | 'unknown'
  /** The board's entry: `unknown` when its file cannot be read as config. */
  entry: McpEntry | 'unknown'
  file?: string
  /** What the person should do, when the state needs it. */
  reason?: string
}

/** The name the server is registered under, the one the Command line uses too. */
const NAME = 'board'

export const CLI_LABEL: Record<AgentClient, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  opencode: 'OpenCode',
}

const OTHER_ADDRESS = (client: AgentClient, file?: string) =>
  file
    ? `${CLI_LABEL[client]} already has a board entry at another address in ${file}, so it was not changed. ` +
      `Remove that entry, then press Connect again.`
    : `Claude Code already has a board entry at another address, so it was not changed. ` +
      `Remove it with: claude mcp remove ${NAME} --scope user, then connect again.`

const NOT_INSTALLED = (client: AgentClient, bin: string) =>
  `${CLI_LABEL[client]} is not installed on this machine: ${bin} did not start. ` +
  `Install ${CLI_LABEL[client]} on the board's machine, then press Connect again.`

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

// --- the CLIs that keep their MCP servers in a file: Codex and OpenCode ---

/** Codex's config folder: CODEX_HOME when set, else `.codex` under the home. */
export function codexConfigFile(home = os.homedir()): string {
  const folder = process.env.CODEX_HOME?.trim()
    ? path.resolve(process.env.CODEX_HOME.trim())
    : path.join(home, '.codex')
  return path.join(folder, 'config.toml')
}

/** OpenCode's global config file: under XDG_CONFIG_HOME when set, else `.config` under the home. */
export function opencodeConfigFile(home = os.homedir()): string {
  const base = process.env.XDG_CONFIG_HOME?.trim()
    ? path.resolve(process.env.XDG_CONFIG_HOME.trim())
    : path.join(home, '.config')
  return path.join(base, 'opencode', 'opencode.json')
}

/** The `[mcp_servers.board]` table of a Codex config, from its header to the next table; null when absent. */
function codexBoardTable(text: string): string | null {
  const lines = text.split('\n')
  const at = lines.findIndex((line) => line.trim() === `[mcp_servers.${NAME}]`)
  if (at < 0) return null
  let end = lines.length
  for (let i = at + 1; i < lines.length; i++) {
    if (/^\s*\[/.test(lines[i])) {
      end = i
      break
    }
  }
  return lines.slice(at + 1, end).join('\n')
}

/** The url a table sets, quoted either way. */
const urlOf = (table: string): string | null => {
  const found = /^\s*url\s*=\s*(?:"([^"]*)"|'([^']*)')/m.exec(table)
  return found ? (found[1] ?? found[2] ?? null) : null
}

/** The OpenCode entry (`mcp.board`) of a parsed config, or null when there is none. */
function opencodeBoard(doc: Record<string, unknown>): Record<string, unknown> | null {
  const mcp = doc.mcp
  if (!isRecord(mcp) || !isRecord(mcp[NAME])) return null
  return mcp[NAME]
}

/** Reads a CLI's file: its text (empty when missing), its parsed document, and why it cannot be used. */
async function readConfig(
  file: string,
  client: AgentClient,
): Promise<{ text: string; doc: Record<string, unknown> | null; reason?: string }> {
  let text = ''
  try {
    text = await fs.readFile(file, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT')
      return {
        text: '',
        doc: null,
        reason: `could not read ${file}: ${(err as NodeJS.ErrnoException).code ?? (err as Error).message}`,
      }
  }
  if (client === 'codex') return { text, doc: null }
  if (text.trim() === '') return { text, doc: {} }
  try {
    const doc = JSON.parse(text) as unknown
    if (!isRecord(doc))
      return {
        text,
        doc: null,
        reason: `${file} is not a JSON object, so the board did not change it. Fix the file, then press Connect again.`,
      }
    return { text, doc }
  } catch {
    try {
      parseJsonc(text)
      // Valid JSONC with comments: writing it back would lose them, so the board leaves the file alone.
      return {
        text,
        doc: null,
        reason: `${file} has comments, which the board would lose if it rewrote the file, so it did not change it. Remove the comments, then press Connect again.`,
      }
    } catch {
      return {
        text,
        doc: null,
        reason: `${file} is not valid JSON, so the board did not change it. Fix the file, then press Connect again.`,
      }
    }
  }
}

/** The state of the board's entry in a Codex or OpenCode file. */
function entryIn(
  client: AgentClient,
  url: string,
  text: string,
  doc: Record<string, unknown> | null,
): McpEntry {
  if (client === 'codex') {
    const table = codexBoardTable(text)
    if (table === null) return 'none'
    return urlOf(table) === url ? 'connected' : 'other'
  }
  const board = doc ? opencodeBoard(doc) : null
  if (!board) return 'none'
  return board.url === url && board.type === 'remote' ? 'connected' : 'other'
}

/** Writes a file whole: a temporary name beside it, renamed over, its mode kept (0600 for a new one). */
async function writeWhole(file: string, text: string) {
  await fs.mkdir(path.dirname(file), { recursive: true })
  let mode = 0o600
  try {
    mode = (await fs.stat(file)).mode & 0o777
  } catch {
    // A new file: private to its owner, as it holds a token.
  }
  const temp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`)
  try {
    await fs.writeFile(temp, text, { encoding: 'utf8', mode })
    await fs.rename(temp, file)
  } catch (err) {
    await fs.rm(temp, { force: true }).catch(() => {})
    throw new Error(
      `could not write ${file}: ${(err as NodeJS.ErrnoException).code ?? (err as Error).message}`,
    )
  }
}

/** Codex's table for the board, appended to its config (the rest of the file is kept as it is). */
function withCodexEntry(text: string, url: string, token: string): string {
  const table = `[mcp_servers.${NAME}]\nurl = "${url}"\nhttp_headers = { Authorization = "Bearer ${token}" }\n`
  return text.trim() === '' ? table : `${text.replace(/\s*$/, '')}\n\n${table}`
}

/** OpenCode's document with the board's remote entry set, the rest of it kept. */
function withOpencodeEntry(doc: Record<string, unknown>, url: string, token: string): string {
  const mcp = isRecord(doc.mcp) ? doc.mcp : {}
  const next = {
    $schema: 'https://opencode.ai/config.json',
    ...doc,
    mcp: {
      ...mcp,
      [NAME]: { type: 'remote', url, enabled: true, headers: { Authorization: `Bearer ${token}` } },
    },
  }
  return `${JSON.stringify(next, null, 2)}\n`
}

/**
 * Whether the CLI starts on this machine: null when it does (a CLI that answers `--version` with an error still
 * starts), the reason when it is not installed. Only a missing program counts as not installed.
 */
function cliStarts(client: AgentClient): Promise<string | null> {
  const bin = client === 'codex' ? config.codexBin : config.opencodeBin
  const args = client === 'codex' ? config.codexArgs : config.opencodeArgs
  return new Promise((resolve) => {
    execFile(bin, [...args, '--version'], { timeout: 15_000, windowsHide: true }, (err) => {
      if (err && (err as NodeJS.ErrnoException).code === 'ENOENT') resolve(NOT_INSTALLED(client, bin))
      else resolve(null)
    })
  })
}

// --- Claude Code: its own CLI keeps the entry ---

async function claudeEntry(url: string): Promise<McpEntry> {
  const got = await runClaudeCommand(['mcp', 'get', NAME])
  if (got.code !== 0) return 'none'
  return got.stdout.includes(url) ? 'connected' : 'other'
}

async function connectClaude(url: string, name: string, at: string): Promise<McpConnectResult> {
  const entry = await claudeEntry(url)
  if (entry === 'connected') return { status: 'already', at }
  if (entry === 'other') return { status: 'failed', at, reason: OTHER_ADDRESS('claude') }
  const token = mintAgentToken(name).token
  const added = await runClaudeCommand([
    'mcp',
    'add',
    '--transport',
    'http',
    '--scope',
    'user',
    NAME,
    url,
    '--header',
    `Authorization: Bearer ${token}`,
  ])
  if (added.code !== 0) {
    const said = `claude mcp add exited with ${added.code ?? added.signal}: ${added.stderr.trim()}`
    // The header carries the token: cut it out of what claude said.
    return { status: 'failed', at, reason: said.split(token).join('<token>') }
  }
  return { status: 'connected', at }
}

// --- Codex and OpenCode: their config file, once the CLI starts here ---

async function connectFile(
  client: 'codex' | 'opencode',
  name: string,
  url: string,
  at: string,
  home: string,
): Promise<McpConnectResult> {
  const file = client === 'codex' ? codexConfigFile(home) : opencodeConfigFile(home)
  const read = await readConfig(file, client)
  if (read.reason) return { status: 'failed', at, reason: read.reason, file }
  const entry = entryIn(client, url, read.text, read.doc)
  if (entry === 'connected') return { status: 'already', at, file }
  if (entry === 'other') return { status: 'failed', at, reason: OTHER_ADDRESS(client, file), file }
  const missing = await cliStarts(client)
  if (missing) return { status: 'failed', at, reason: missing }
  const token = mintAgentToken(name).token
  const text =
    client === 'codex' ? withCodexEntry(read.text, url, token) : withOpencodeEntry(read.doc ?? {}, url, token)
  await writeWhole(file, text)
  return { status: 'connected', at, file }
}

/**
 * Registers the board's MCP server with `client`'s CLI on this machine, its token named `name`. Answers connected,
 * already, or failed with the reason and the next step.
 */
export async function connectMcp(
  client: AgentClient,
  name: string,
  boardUrl: string = config.boardUrl,
  now = new Date(),
  home = os.homedir(),
): Promise<McpConnectResult> {
  const at = now.toISOString()
  const url = `${boardUrl}/api/mcp`
  try {
    if (client === 'claude') return await connectClaude(url, name, at)
    return await connectFile(client, name, url, at, home)
  } catch (err) {
    // A claude that cannot start, or outlives its timeout: the runner's own message, which names no token.
    return { status: 'failed', at, reason: (err as Error).message }
  }
}

/**
 * The state of the board's MCP server in `client`'s CLI on this machine, read without changing anything: the
 * Connect an agent page shows it before and after Connect.
 */
export async function mcpStatus(
  client: AgentClient,
  boardUrl: string = config.boardUrl,
  home = os.homedir(),
): Promise<McpStatus> {
  const at = new Date().toISOString()
  const url = `${boardUrl}/api/mcp`
  if (client === 'claude') {
    try {
      return { client, at, cli: 'found', entry: await claudeEntry(url) }
    } catch (err) {
      return { client, at, cli: 'missing', entry: 'unknown', reason: (err as Error).message }
    }
  }
  const file = client === 'codex' ? codexConfigFile(home) : opencodeConfigFile(home)
  const read = await readConfig(file, client)
  const missing = await cliStarts(client)
  const cli = missing ? 'missing' : 'found'
  if (read.reason) return { client, at, cli, entry: 'unknown', file, reason: read.reason }
  return {
    client,
    at,
    cli,
    entry: entryIn(client, url, read.text, read.doc),
    file,
    ...(missing ? { reason: missing } : {}),
  }
}
