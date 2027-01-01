import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { db } from '#/db'
import type { AgentClient } from '#/lib/constants'
import { type BoardAddress, addressFor, servedAddress } from './boardAddress'
import { config } from './config'
import { runClaudeCommand } from './claude'
import { agentTokenOf } from './credentials'
import { parseJsonc } from './opencodeConfig'
import { mintAgentToken, revokeAgentToken } from './tokens'
import { parse as parseToml } from 'smol-toml'

/** Integers past a double's exact range are kept as BigInt, so a valid config with one is read, not refused. */
const TOML_OPTIONS = { integersAsBigInt: 'asNeeded' } as const

/**
 * Registers the board's MCP server with the agent CLI the Connect an agent page picked, on this machine, the
 * way that CLI keeps its MCP servers: Claude Code through its own `claude mcp add` (user scope), Codex through
 * `[mcp_servers.board]` in its config.toml, and OpenCode through `mcp.board` in its global opencode.json. Every
 * one of them carries the Bearer token of an agent token the board mints for it, named `name` (the page's name
 * field). Nothing changes when the server is already registered at that address; an entry named board at
 * another address is left alone and reported, so the person removes it themselves. The exception is the board's
 * own other address (its local address or the tailnet origin it serves): that entry was made by an earlier Connect
 * at the address the switch had, so it is replaced.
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

/**
 * What the board's entry is in this CLI's setup: none, one at this address, one at another address, or one at
 * this address that is turned off (Connect turns it on again).
 */
export type McpEntry = 'connected' | 'other' | 'none' | 'disabled' | 'stale'

/** The state of a CLI's MCP setup on this machine, read without changing anything. */
export interface McpStatus {
  client: AgentClient
  at: string
  /** Whether the CLI starts here: found, missing (not installed), or unknown (it did not answer). */
  cli: 'found' | 'missing' | 'unknown'
  /** The board's entry: `unknown` when its file cannot be read as config. */
  entry: McpEntry | 'unknown'
  file?: string
  /** What the person should do, when the state needs it. A command to type is between backticks: the page shows it as code. */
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
    : `Claude Code already has a board entry this board does not change (at another address, or in a scope other than user). ` +
      `See its scope with \`claude mcp get ${NAME}\`, remove it with \`claude mcp remove ${NAME} --scope <that scope>\`, then press Connect again.`

const CANNOT_RUN = (client: AgentClient, bin: string, code: string) =>
  `${CLI_LABEL[client]} could not be started from ${bin} (${code}). Check that it is the program, and runnable, then press Connect again.` +
  SHIM_HINT(client)

/** On Windows an npm install is a .cmd shim the board cannot start: the program's .exe is what it needs. */
const SHIM_HINT = (client: AgentClient) =>
  process.platform === 'win32'
    ? ` An npm install is a .cmd shim the board cannot start: set ${client === 'codex' ? 'CODEX_BIN' : 'OPENCODE_BIN'} to the full path of its .exe.`
    : ''

const NOT_INSTALLED = (client: AgentClient, bin: string) =>
  `${CLI_LABEL[client]} is not installed on this machine: ${bin} did not start. ` +
  `Install ${CLI_LABEL[client]} on the board's machine, then press Connect again.` +
  SHIM_HINT(client)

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

/**
 * Whether a JSON number keeps no exact double: one that overflows or underflows, or has more significant digits than a
 * double keeps (15). Its own source text is read (the parser gives it to a reviver), so no digit of a string or a
 * comment counts as a number, and zeros around the digits do not.
 */
function numberIsLossy(value: number, source: string): boolean {
  const digits = source.replace(/[eE].*$/, '').replace(/\D/g, '')
  const significant = digits.replace(/^0+|0+$/g, '').length
  return !Number.isFinite(value) || (value === 0 && significant > 0) || significant > 15
}

/** The line range of the board's table in a Codex config (header to the next table), or null when there is none. */
/**
 * Each line of a TOML text, read for its place: `top` when it starts outside any array, inline table and multi-line
 * string (so a line of their text is not a key or a table), and `header` when it is a table header at that place.
 */
function tomlLines(lines: string[]): { top: boolean; header: boolean }[] {
  let depth = 0
  let multi: string | null = null
  return lines.map((line) => {
    const top = multi === null && depth === 0
    const header = top && /^\s*\[/.test(line)
    let i = 0
    while (i < line.length) {
      if (multi !== null) {
        if (multi[0] === '"' && line[i] === '\\') {
          i += 2
          continue
        }
        if (line.startsWith(multi, i)) {
          // The closing run is three quotes, or up to five with two of them the string's own.
          let j = i + 3
          while (j < line.length && line[j] === multi[0] && j - i < 5) j++
          multi = null
          i = j
          continue
        }
        i++
        continue
      }
      const c = line[i]
      if (c === '#') break
      if (c === '"' || c === "'") {
        if (line.startsWith(c.repeat(3), i)) {
          multi = c.repeat(3)
          i += 3
          continue
        }
        let j = i + 1
        while (j < line.length && line[j] !== c) {
          if (c === '"' && line[j] === '\\') j++
          j++
        }
        i = j + 1
        continue
      }
      if (c === '[' || c === '{') depth++
      else if (c === ']' || c === '}') depth = Math.max(0, depth - 1)
      i++
    }
    return { top, header }
  })
}

/**
 * The table a header line opens, read by the parser: its key path, and whether it is an array of tables. Null when the
 * line is not a header the parser reads.
 */
function tomlHeaderPath(line: string): { path: string[]; array: boolean } | null {
  let node: unknown
  try {
    node = parseToml(`${line.trim()}\n`)
  } catch {
    return null
  }
  const path: string[] = []
  while (isRecord(node) && Object.keys(node).length === 1) {
    const key = Object.keys(node)[0]
    path.push(key)
    node = node[key]
  }
  return { path, array: Array.isArray(node) }
}

/** The line range of the board's table in a Codex config (header to the next table), or null when there is none. */
function codexBoardRange(lines: string[]): { start: number; end: number } | null {
  const flags = tomlLines(lines)
  const headers = flags.flatMap((f, n) => (f.header ? [n] : []))
  const at = headers.findIndex((n) => {
    const table = tomlHeaderPath(lines[n])
    return (
      table !== null && !table.array && table.path.join('\u0000') === ['mcp_servers', NAME].join('\u0000')
    )
  })
  if (at < 0) return null
  return { start: headers[at], end: headers[at + 1] ?? lines.length }
}

/** The OpenCode entry (`mcp.board`) of a parsed config, or null when there is none. */
function opencodeBoard(doc: Record<string, unknown>): Record<string, unknown> | null {
  const mcp = doc.mcp
  if (!isRecord(mcp) || !isRecord(mcp[NAME])) return null
  return mcp[NAME]
}

/** Whether an OpenCode board entry is on, and carries a Bearer token that signs in with full scope. */
function opencodeEntrySignsIn(board: Record<string, unknown>): boolean {
  if (!isRecord(board.headers)) return false
  // One Authorization header, in any letter case: two are not one token, so the entry does not sign in.
  const values = Object.entries(board.headers)
    .filter(([name]) => /^authorization$/i.test(name))
    .map(([, value]) => value)
  if (values.length !== 1) return false
  const bearer = typeof values[0] === 'string' ? /^\s*bearer\s+(\S+)\s*$/i.exec(values[0])?.[1] : undefined
  const hit = bearer === undefined ? null : agentTokenOf(db.$client, bearer)
  return hit !== null && hit.scope === 'full'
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
        reason: `could not read ${file}: ${(err as NodeJS.ErrnoException).code ?? (err as Error).message}. Fix it so the board can read it, then press Connect again.`,
      }
  }
  if (client === 'codex') {
    // mcp_servers written as keys at the top of the file (an inline table, or dotted keys): the board adds its own
    // table beside them, which TOML does not allow there, so the file is not changed.
    const lines = text.split('\n')
    const flags = tomlLines(lines)
    // Only the root's own keys: a line after the first table header belongs to that table, not to the root.
    const firstHeader = flags.findIndex((f) => f.header)
    const rootEnd = firstHeader < 0 ? lines.length : firstHeader
    if (
      lines.some(
        (line, n) =>
          n < rootEnd &&
          flags[n].top &&
          keyOfLine(line) === 'mcp_servers' &&
          // Dotted keys, or an inline table: a scalar mcp_servers is another refusal (its value is not a table).
          /^\s*(?:"(?:\\.|[^"\\])*"|'[^']*'|[^"'=\s.])+\s*\.|=\s*\{/.test(
            // A comment or a string's text is not code: a `= {` in one does not make an inline table.
            line.replace(/"""[\s\S]*$|'''[\s\S]*$|"(?:\\.|[^"\\])*"|'[^']*'|#.*$/g, '""'),
          ),
      )
    )
      return {
        text,
        doc: null,
        reason: `${file} has mcp_servers written as keys (an inline table, or dotted keys), so the board did not change it. Move the servers into their own [mcp_servers.<name>] tables, then press Connect again.`,
      }
    let doc: unknown
    try {
      doc = parseToml(text.replace(/^\uFEFF/, ''), TOML_OPTIONS)
    } catch {
      return {
        text,
        doc: null,
        reason: `${file} is not valid TOML, so the board did not change it. Fix the file, then press Connect again.`,
      }
    }
    const problem = codexShapeProblem(doc as Record<string, unknown>)
    return problem
      ? {
          text,
          doc: null,
          reason: `${file} ${problem} The board did not change it. Fix it, then press Connect again.`,
        }
      : { text, doc: doc as Record<string, unknown> }
  }
  // A UTF-8 byte order mark is not a comment, and not part of the JSON.
  const bare = text.replace(/^﻿/, '')
  if (bare.trim() === '') return { text, doc: {} }
  try {
    // A JSON number a double does not keep exactly: the document is not rewritten from it. Read as the parser reads
    // it, from a valid document only, so a comment's digits are not called a number.
    let lossy = false
    const doc = JSON.parse(bare, (_key, value: unknown, context?: { source?: string }) => {
      if (
        typeof value === 'number' &&
        typeof context?.source === 'string' &&
        numberIsLossy(value, context.source)
      )
        lossy = true
      return value
    }) as unknown
    if (!isRecord(doc))
      return {
        text,
        doc: null,
        reason: `${file} is not a JSON object, so the board did not change it. Fix the file, then press Connect again.`,
      }
    if (lossy)
      return {
        text,
        doc: null,
        reason: `${file} has a number too long for the board to keep exactly, so it did not change the file. Fix that number, then press Connect again.`,
      }
    return { text, doc }
  } catch {
    try {
      parseJsonc(bare)
      // A comment is text outside a string: a trailing comma alone is not one.
      if (!/\/\/|\/\*/.test(bare.replace(/"(?:\\.|[^"\\])*"/g, '""')))
        return {
          text,
          doc: null,
          reason: `${file} is not valid JSON (a trailing comma, perhaps), so the board did not change it. Fix the file, then press Connect again.`,
        }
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

/** The board's table in a parsed Codex config, or null when there is none. */
function codexBoard(doc: Record<string, unknown> | null): Record<string, unknown> | null {
  const servers = doc && isRecord(doc.mcp_servers) ? doc.mcp_servers : null
  const board = servers && isRecord(servers[NAME]) ? servers[NAME] : null
  return board
}

/**
 * Why Connect would refuse to rewrite this Codex file, or null when it would write it. The trial uses a placeholder
 * token: nothing is minted or written, so the status can say the same answer Connect gives.
 */
function codexWriteRefusal(
  file: string,
  text: string,
  doc: Record<string, unknown> | null,
  url: string,
): string | null {
  const trial = withCodexEntry(text, url, 'probe-token', doc)
  if (trial === null)
    return `The board's entry in ${file} has headers this board cannot read safely, so it did not change the file. Edit its http_headers there, or remove the entry, then press Connect again.`
  return codexChangeOk(doc ?? {}, trial, url, 'probe-token') ? null : notOneEntry(file)
}

/** Whether the board's headers are in a table of their own: a top-level header that the parser reads as it. */
function codexHeadersTableIn(text: string): boolean {
  const lines = text.split('\n')
  const flags = tomlLines(lines)
  const want = ['mcp_servers', NAME, 'http_headers'].join('\u0000')
  return flags.some((f, n) => {
    if (!f.header) return false
    const table = tomlHeaderPath(lines[n])
    return table !== null && !table.array && table.path.join('\u0000') === want
  })
}

/**
 * The reason a Codex entry whose headers are in a table of their own is not rewritten, or null when it does not need
 * one. A connected entry whose token signs in is left as it is; a switched-off one whose token signs in is switched
 * on by hand; any other gets the refusal and the step.
 */
function codexHeadersTableReason(
  file: string,
  text: string,
  entry: McpEntry,
  doc: Record<string, unknown> | null,
): string | null {
  if (entry === 'other' || !codexHeadersTableIn(text)) return null
  if (entry === 'connected' && entryTokenLive('codex', doc)) return null
  if (entry === 'disabled' && entryTokenLive('codex', doc))
    return `${file} has the board's entry switched off (enabled = false), with its headers in a table of their own, which the board does not rewrite. Its token signs in, so set enabled = true there, then press Connect again.`
  return `${file} has the board's headers in a table of their own, which the board does not rewrite, so it did not change it. Set its Authorization to a live token there, or remove that table, then press Connect again.`
}

/** What in a parsed Codex config the board cannot keep as it is: a table that is not a table, or the board's headers. */
function codexShapeProblem(doc: Record<string, unknown>): string | null {
  if (doc.mcp_servers !== undefined && !isRecord(doc.mcp_servers))
    return 'has an mcp_servers setting that is not a table.'
  const board = codexBoard(doc)
  if (
    doc.mcp_servers !== undefined &&
    isRecord(doc.mcp_servers) &&
    doc.mcp_servers[NAME] !== undefined &&
    !board
  )
    return "has the board's mcp_servers entry that is not a table."
  if (board && board.http_headers !== undefined && !isRecord(board.http_headers))
    return "has the board's http_headers that is not a table."
  // A stdio server (a command) under the board's name is another entry: the board leaves it alone.
  const stdio = ['command', 'args', 'env', 'cwd'].filter((key) => board?.[key] !== undefined)
  if (board && stdio.length > 0)
    return `has a ${stdio.join(', ')} setting for the board, which is a stdio server, not this board's entry, so the board leaves it alone.`
  return null
}

/**
 * Whether the rewritten Codex config is the board's change and nothing else: it parses as TOML, the board's table
 * sets the address and one Authorization header that signs with this token, and everything else (the other servers,
 * the other keys of the board's table, the rest of the file) is as it was before.
 */
function codexChangeOk(before: Record<string, unknown>, text: string, url: string, token: string): boolean {
  let after: Record<string, unknown>
  try {
    after = parseToml(text, TOML_OPTIONS) as Record<string, unknown>
  } catch {
    return false
  }
  const board = codexBoard(after)
  // A board entry that is switched off after the change is not the one Connect was asked to write.
  if (!board || board.url !== url || board.enabled === false) return false
  const headers = isRecord(board.http_headers) ? board.http_headers : {}
  const authorizations = Object.entries(headers).filter(([name]) => /^authorization$/i.test(name))
  if (authorizations.length !== 1 || authorizations[0][1] !== `Bearer ${token}`) return false
  const parts = (doc: Record<string, unknown>) => {
    const { mcp_servers: servers, ...rest } = doc
    const { [NAME]: own, ...others } = isRecord(servers) ? servers : {}
    const { url: _url, enabled: _enabled, http_headers: _headers, ...keep } = isRecord(own) ? own : {}
    return { rest, others, keep }
  }
  const otherHeaders = (doc: Record<string, unknown>) => {
    const headers = codexBoard(doc)?.http_headers
    return isRecord(headers) ? Object.entries(headers).filter(([name]) => !/^authorization$/i.test(name)) : []
  }
  return (
    isDeepStrictEqual(parts(before), parts(after)) &&
    isDeepStrictEqual(otherHeaders(before), otherHeaders(after))
  )
}

/**
 * The Authorization header values the board's entry in a CLI's file carries, in file order, each as its Bearer token
 * (null for a value that is not one). Any letter case of the name counts; another header that only ends in
 * "authorization" (X-Authorization) does not.
 */
function entryAuthorizations(
  client: 'codex' | 'opencode',
  doc: Record<string, unknown> | null,
): (string | null)[] {
  const bearerOf = (value: unknown): string | null => {
    const found = typeof value === 'string' ? /^\s*bearer\s+(\S+)\s*$/i.exec(value) : null
    return found ? found[1] : null
  }
  if (client === 'codex') {
    const headers = codexBoard(doc)?.http_headers
    if (!isRecord(headers)) return []
    return Object.entries(headers)
      .filter(([name]) => /^authorization$/i.test(name))
      .map(([, value]) => bearerOf(value))
  }
  const board = doc ? opencodeBoard(doc) : null
  const headers = board && isRecord(board.headers) ? board.headers : null
  if (!headers) return []
  return Object.entries(headers)
    .filter(([name]) => /^authorization$/i.test(name))
    .map(([, value]) => bearerOf(value))
}

/**
 * The bearer token the board's entry in a CLI's file carries, or null when it carries none, or more than one
 * Authorization header: two headers are not one token, so the entry is not read as signing in.
 */
function entryBearer(client: 'codex' | 'opencode', doc: Record<string, unknown> | null): string | null {
  const all = entryAuthorizations(client, doc)
  return all.length === 1 ? all[0] : null
}

/** Whether the board's entry carries a token that still signs in: a revoked, expired or missing one does not. */
function entryTokenLive(client: 'codex' | 'opencode', doc: Record<string, unknown> | null): boolean {
  const bearer = entryBearer(client, doc)
  const hit = bearer === null ? null : agentTokenOf(db.$client, bearer)
  return hit !== null && hit.scope === 'full'
}

/**
 * The board's own addresses other than `url`: the address it is reached at on this machine and the tailnet origin
 * it serves, each with the MCP path. An entry under the board's name at one of them was made by an earlier Connect
 * at the other address (the switch was flipped), so Connect replaces it instead of refusing it.
 */
function ownOtherAddresses(url: string): string[] {
  const origins = [addressFor(false), servedAddress()]
  return origins
    .filter((origin): origin is string => typeof origin === 'string' && origin !== '')
    .map((origin) => `${origin}/api/mcp`)
    .filter((own) => own !== url)
}

/**
 * The address the board's entry in a Codex or OpenCode file is read at: the board's own other address when the entry
 * holds one, else `url`. Connect and the status read the entry there, so an entry at the other address is the
 * board's own, not a foreign one.
 */
function entryAddress(
  client: 'codex' | 'opencode',
  url: string,
  doc: Record<string, unknown> | null,
): string {
  const board = client === 'codex' ? codexBoard(doc) : doc ? opencodeBoard(doc) : null
  const held = board?.url
  return typeof held === 'string' && ownOtherAddresses(url).includes(held) ? held : url
}

/** The state of the board's entry in a Codex or OpenCode file. */
function entryIn(client: AgentClient, url: string, doc: Record<string, unknown> | null): McpEntry {
  if (client === 'codex') {
    const board = codexBoard(doc)
    if (!board || typeof board.url !== 'string') return 'none'
    if (board.url !== url) return 'other'
    return board.enabled === false ? 'disabled' : 'connected'
  }
  const board = doc ? opencodeBoard(doc) : null
  if (!board) return 'none'
  if (board.url !== url || board.type !== 'remote') return 'other'
  return board.enabled === false ? 'disabled' : 'connected'
}

/**
 * Writes a file whole: a temporary name beside its target, renamed over it. A symlink is followed, so the file it
 * points at is the one written and the link stays. The file keeps its mode; a new one is private to its owner,
 * as it holds a token.
 */
/** The file a write lands in: a symlink's target, also one that does not exist yet, so the link stays a link. */
async function targetOf(file: string): Promise<string> {
  try {
    return await fs.realpath(file)
  } catch {
    try {
      // A relative link is read from the folder it really is in (a symlinked folder is followed first).
      const folder = await fs.realpath(path.dirname(file)).catch(() => path.dirname(file))
      return path.resolve(folder, await fs.readlink(file))
    } catch {
      return file
    }
  }
}

async function writeWhole(file: string, text: string) {
  const target = await targetOf(file)
  await fs.mkdir(path.dirname(target), { recursive: true })
  let mode = 0o600
  try {
    mode = (await fs.stat(target)).mode & 0o777
  } catch {
    // A new file: private to its owner.
  }
  const temp = path.join(path.dirname(target), `.${path.basename(target)}.${process.pid}.${Date.now()}.tmp`)
  try {
    await fs.writeFile(temp, text, { encoding: 'utf8', mode })
    await fs.rename(temp, target)
  } catch (err) {
    await fs.rm(temp, { force: true }).catch(() => {})
    throw new Error(
      `could not write ${target}: ${(err as NodeJS.ErrnoException).code ?? (err as Error).message}`,
    )
  }
}

/**
 * Codex's config with the board's table set: the table replaced where it is (a disabled one turned on, its token
 * new) or appended when there is none. The rest of the file, and the table's other keys, are kept as they are.
 */
/** A header value as TOML writes it: a string, a number or a boolean; another kind is not written back. */
function tomlHeaderValue(value: unknown): string | null {
  if (typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'boolean') return String(value)
  if (typeof value === 'bigint') return value.toString()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return null
}

/** The refusal for a Codex entry the board cannot rewrite as one table of its own (a [mcp_servers] inline or dotted one). */
const notOneEntry = (file: string) =>
  `The board could not check its change to ${file} as one board entry, so it did not change the file. Edit the board's MCP entry there, or remove it, then press Connect again.`

/**
 * The key a line of a TOML table body sets, with its escapes decoded (`"url" = ...` is `url`). A line the parser
 * cannot read alone (the first line of a multi-line value) is read by its text.
 */
function keyOfLine(line: string): string | null {
  try {
    const keys = Object.keys(parseToml(`${line.trim()}\n`))
    return keys.length === 1 ? keys[0] : null
  } catch {
    // The first line of a multi-line value: its key alone is parsed (with a placeholder value), so an escaped spelling
    // of the key is decoded as well.
    // The key runs to the first `=` outside its quotes (a quoted segment may hold one: `http_headers."X=Y" = ...`).
    const key = /^\s*((?:"(?:\\.|[^"\\])*"|'[^']*'|[^"'=])+?)\s*=/.exec(line)
    if (!key) return null
    try {
      const keys = Object.keys(parseToml(`${key[1]} = 0\n`))
      return keys.length === 1 ? keys[0] : null
    } catch {
      return null
    }
  }
}

/** Writes the board's table: its header line, its url, and one inline http_headers table (Authorization first). */
function withCodexEntry(
  text: string,
  url: string,
  token: string,
  doc: Record<string, unknown> | null,
): string | null {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.split('\n')
  const range = codexBoardRange(lines)
  if (range) {
    const body = lines.slice(range.start + 1, range.end)
    // The headers the entry had besides Authorization are kept as they were parsed, dotted ones too (folded in).
    const headers = codexBoard(doc)?.http_headers
    const others: string[] = []
    for (const [name, value] of Object.entries(isRecord(headers) ? headers : {})) {
      if (/^authorization$/i.test(name)) continue
      const written = tomlHeaderValue(value)
      if (written === null) return null
      others.push(`${JSON.stringify(name)} = ${written}`)
    }
    const pairs = [`Authorization = "Bearer ${token}"`, ...others].join(', ')
    // The header line stays as it was, its comment included.
    const header = lines[range.start].replace(/\r$/, '')
    const table = [header, `url = "${url}"`, `http_headers = { ${pairs} }`].map(
      (line) => line + (eol === '\r\n' ? '\r' : ''),
    )
    // The old url, switch and headers lines (dotted ones too) go; the other keys of the table stay as written.
    // A value that runs over several lines (an inline table spread over lines) goes with its key: the lines after
    // the key's first line are not at the top of a line, so they follow it.
    const flags = tomlLines(lines)
    let dropping = false
    const kept = body.filter((line, k) => {
      const flag = flags[range.start + 1 + k]
      if (flag.top) dropping = ['url', 'enabled', 'http_headers'].includes(keyOfLine(line) ?? '')
      return !dropping
    })
    const out = [...lines.slice(0, range.start), ...table, ...kept, ...lines.slice(range.end)].join('\n')
    return out.endsWith('\r') ? out.slice(0, -1) : out
  }
  const table = [
    `[mcp_servers.${NAME}]`,
    `url = "${url}"`,
    `http_headers = { Authorization = "Bearer ${token}" }`,
  ]
  const block = table.join(eol)
  return text.trim() === '' ? `${block}${eol}` : `${text.replace(/\s*$/, '')}${eol}${eol}${block}${eol}`
}

/** OpenCode's document with the board's remote entry set (turned on), the rest of it kept. */
function withOpencodeEntry(doc: Record<string, unknown>, url: string, token: string): string {
  const mcp = isRecord(doc.mcp) ? doc.mcp : {}
  // The entry keeps its own other keys (a timeout, say) and its other headers; the address, the type, the switch
  // and the token are set.
  const old = opencodeBoard(doc) ?? {}
  const oldHeaders = isRecord(old.headers) ? old.headers : {}
  const next = {
    $schema: 'https://opencode.ai/config.json',
    ...doc,
    mcp: {
      ...mcp,
      [NAME]: {
        ...old,
        type: 'remote',
        url,
        enabled: true,
        headers: {
          ...Object.fromEntries(
            Object.entries(oldHeaders).filter(([name]) => !/^authorization$/i.test(name)),
          ),
          Authorization: `Bearer ${token}`,
        },
      },
    },
  }
  return `${JSON.stringify(next, null, 2)}\n`
}

/**
 * The reason with the token cut out of it, in whole or in part: claude's stderr is kept as its last characters,
 * so the token can begin there, cut short. Any tail of the token of at least 8 characters goes too.
 */
export function redactToken(said: string, token: string): string {
  let out = said.split(token).join('<token>')
  for (let k = token.length - 1; k >= 8; k--) {
    const tail = token.slice(-k)
    if (out.includes(tail)) out = out.split(tail).join('<token>')
  }
  return out
}

/**
 * Whether the CLI starts on this machine: null when it does (a CLI that answers `--version` with an error still
 * starts), else the reason and whether the program is missing (not installed) or there but unable to run.
 */
function cliStarts(client: AgentClient): Promise<{ reason: string; missing: boolean } | null> {
  const bin = client === 'codex' ? config.codexBin : config.opencodeBin
  const args = client === 'codex' ? config.codexArgs : config.opencodeArgs
  return new Promise((resolve) => {
    const posix = process.platform !== 'win32'
    const child = spawn(bin, [...args, '--version'], { stdio: 'ignore', windowsHide: true, detached: posix })
    const timer = setTimeout(() => {
      // Its own process group goes with it, so what the check started does not outlive it.
      if (posix && child.pid !== undefined) {
        try {
          process.kill(-child.pid, 'SIGKILL')
        } catch {
          // Already gone.
        }
      } else child.kill('SIGKILL')
      resolve({
        reason: `${CLI_LABEL[client]} did not answer ${bin} --version within 15 seconds, so the board cannot tell that it runs. Check that it starts from a shell, then press Connect again.`,
        missing: false,
      })
    }, 15_000)
    child.on('error', (err) => {
      clearTimeout(timer)
      const code = (err as NodeJS.ErrnoException).code
      // ENOENT also comes from a script's missing interpreter: a binary that exists is there, though it cannot run.
      // A bare name or a relative path that the PATH or the working folder holds is there too.
      const there =
        path.isAbsolute(bin) || bin.includes('/') || bin.includes(path.sep)
          ? existsSync(bin)
          : (process.env.PATH ?? '')
              .split(path.delimiter)
              .some((dir) => dir !== '' && existsSync(path.join(dir, bin)))
      if (code === 'ENOENT' && !there) resolve({ reason: NOT_INSTALLED(client, bin), missing: true })
      else resolve(code ? { reason: CANNOT_RUN(client, bin, code), missing: false } : null)
    })
    child.on('exit', () => {
      clearTimeout(timer)
      resolve(null)
    })
  })
}

// --- Claude Code: its own CLI keeps the entry ---

/**
 * What claude holds under the board's name. `replaces` is set for an entry in the user scope at the board's other
 * own address: Connect replaces it, as the address was switched; any other address is another entry.
 */
async function claudeEntry(
  url: string,
): Promise<{ entry: McpEntry; replaces: boolean; previous: number | null }> {
  const got = await runClaudeCommand(['mcp', 'get', NAME])
  if (got.code !== 0) return { entry: 'none', replaces: false, previous: null }
  // The address is the URL line's, whole: a longer address that contains the board's is another one.
  const address = /^\s*URL:\s*(\S+)/m.exec(got.stdout)?.[1]
  // Only the user scope is the board's to write and to read as connected: a project or local entry at this
  // address is another one, reported as such (the scope claude prints says which).
  const scope = /^\s*Scope:\s*(.+)$/m.exec(got.stdout)?.[1]
  const userScope = scope === undefined || /\buser\b/i.test(scope)
  const replaces =
    address !== url && address !== undefined && userScope && ownOtherAddresses(url).includes(address)
  if ((address !== url && !replaces) || (scope !== undefined && !userScope))
    return { entry: 'other', replaces: false, previous: null }
  // claude prints the headers of the entry: without an agent token that signs in, the entry cannot sign in either.
  const bearer = /Authorization:\s*bearer\s+(\S+)/i.exec(got.stdout)
  const hit = bearer ? agentTokenOf(db.$client, bearer[1]) : null
  const live = hit !== null && hit.scope === 'full'
  const entry: McpEntry = live ? 'connected' : 'stale'
  return { entry, replaces, previous: live ? hit.id : null }
}

/** Whether the board's entry is at `url` and signs in: the add went in, though claude's answer did not say so. */
const claudeLanded = (url: string) =>
  claudeEntry(url).then(
    ({ entry }) => entry === 'connected',
    () => false,
  )

/** The token the replaced entry carried is revoked once the new entry is in, as the Codex and OpenCode files do. */
function revokePrevious(previous: number | null) {
  if (previous === null) return
  try {
    revokeAgentToken(previous)
  } catch {
    // Already revoked: nothing to do.
  }
}

/** What the answer says when the entry was removed before the add failed: Connect adds it again. */
const removedFirst = (replaces: boolean) =>
  `The entry that was at this address was removed first, ${replaces ? 'so the board could replace it' : 'because its token no longer signed in'}: press Connect again to add it.`

async function connectClaude(url: string, name: string, at: string): Promise<McpConnectResult> {
  const { entry, replaces, previous } = await claudeEntry(url)
  if (entry === 'connected' && !replaces) return { status: 'already', at }
  if (entry === 'other') return { status: 'failed', at, reason: OTHER_ADDRESS('claude') }
  // The token is minted first: a name the board refuses leaves the entry it found.
  const minted = mintAgentToken(name)
  const token = minted.token
  let removed = false
  if (entry === 'stale' || replaces) {
    // Its token no longer signs in, or it is at the board's other address: the entry is removed, and added again
    // below at this address with the new token.
    let gone
    try {
      gone = await runClaudeCommand(['mcp', 'remove', NAME, '--scope', 'user'])
    } catch (err) {
      revokeAgentToken(minted.id)
      throw err
    }
    if (gone.code !== 0) {
      // The entry is in another scope (a local one, say): the board cannot remove it, so it says how.
      revokeAgentToken(minted.id)
      return {
        status: 'failed',
        at,
        reason: `claude could not remove the ${replaces ? 'board entry at the other address' : 'stale board entry'} (${redactToken(gone.stderr.trim(), token) || 'exit ' + gone.code}). See its scope with \`claude mcp get ${NAME}\`, remove it with \`claude mcp remove ${NAME} --scope <that scope>\`, then press Connect again.`,
      }
    }
    removed = true
  }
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
  ]).catch(async (err: unknown) => {
    // The add did not run to an answer. If the entry is there, it went in with this token and signs in: it stays.
    if (await claudeLanded(url)) return null
    revokeAgentToken(minted.id)
    // The replaced entry was removed above and is not back: its token signs in nowhere, so it is revoked too.
    revokePrevious(previous)
    throw removed ? new Error(`${(err as Error).message} ${removedFirst(replaces)}`) : err
  })
  if (added === null) {
    revokePrevious(previous)
    return { status: 'connected', at }
  }
  if (added.code !== 0) {
    // The entry may have gone in all the same; if it did, it signs in with this token and stays.
    if (await claudeLanded(url)) {
      revokePrevious(previous)
      return { status: 'connected', at }
    }
    // Nothing went in with that token: it is revoked rather than left signing in.
    revokeAgentToken(minted.id)
    // The replaced entry was removed above and is not back: its token is revoked too.
    revokePrevious(previous)
    const said = `claude mcp add exited with ${added.code ?? added.signal}: ${added.stderr.trim()}`
    const note = removed ? ` ${removedFirst(replaces)}` : ' Then press Connect again.'
    return { status: 'failed', at, reason: redactToken(said, token) + note }
  }
  revokePrevious(previous)
  return { status: 'connected', at }
}

// --- Codex and OpenCode: their config file, once the CLI starts here ---

/**
 * What opencode.jsonc beside `file` says about the board at `url`. OpenCode reads it after opencode.json, so its
 * board entry is the one in use: `none` (no board entry there), `live` (a remote entry at this address, on, whose
 * token signs in), or `refused` with the reason and the file, which Connect and the status both give.
 */
type OpencodeSibling =
  | { state: 'none' }
  | { state: 'live' }
  | { state: 'refused'; reason: string; file: string }

async function opencodeSibling(file: string, url: string): Promise<OpencodeSibling> {
  const jsonc = file.replace(/\.json$/, '.jsonc')
  let text: string
  try {
    text = await fs.readFile(jsonc, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { state: 'none' }
    return {
      state: 'refused',
      reason: `could not read ${jsonc}: ${(err as NodeJS.ErrnoException).code ?? (err as Error).message}. Fix it so the board can read it, then press Connect again.`,
      file: jsonc,
    }
  }
  let sibling: unknown
  try {
    sibling = parseJsonc(text)
  } catch {
    // OpenCode reads this file after opencode.json: one it cannot parse may hold the board's entry, so it is not skipped.
    return {
      state: 'refused',
      reason: `${jsonc} is not valid JSON, so the board cannot tell whether it holds the board's entry, and OpenCode reads it. Fix the file, then press Connect again.`,
      file: jsonc,
    }
  }
  if (isRecord(sibling) && sibling.mcp !== undefined && !isRecord(sibling.mcp))
    return {
      state: 'refused',
      reason: `${jsonc} has an mcp setting that is not an object, so the board did not change it. Fix it, then press Connect again.`,
      file: jsonc,
    }
  const board = isRecord(sibling) ? opencodeBoard(sibling) : null
  if (!board) return { state: 'none' }
  // A local server (a command) under the board's name is another server, not an entry at another address.
  if (board.type === 'local' || board.command !== undefined)
    return {
      state: 'refused',
      reason: `${jsonc} has a local server (a command) under the board's name, which is not this board's entry, so the board did not change it. Rename or remove it there, then press Connect again.`,
      file: jsonc,
    }
  // The same address does not settle it: the file's entry (its type, its switch, its token) is the one OpenCode uses.
  if (board.url !== url) return { state: 'refused', reason: OTHER_ADDRESS('opencode', jsonc), file: jsonc }
  if (board.type !== 'remote' || board.enabled === false || !opencodeEntrySignsIn(board))
    return {
      state: 'refused',
      reason: `${jsonc} has the board's entry, but it is not a live remote entry (switched off, another type, or a token that does not sign in), so it was not changed. Remove that entry, then press Connect again.`,
      file: jsonc,
    }
  return { state: 'live' }
}

/** The reason an opencode.json whose mcp is not an object is not used, or null. */
function opencodeMcpNotObject(file: string, doc: Record<string, unknown> | null): string | null {
  if (!doc || doc.mcp === undefined) return null
  if (!isRecord(doc.mcp))
    return `${file} has an mcp setting that is not an object, so the board did not change it. Fix it, then press Connect again.`
  // The board's own entry that is not an object is a broken shape too: the board would replace that value.
  if (doc.mcp[NAME] !== undefined && !isRecord(doc.mcp[NAME]))
    return `${file} has the board's mcp entry that is not an object, so the board did not change it. Fix it, then press Connect again.`
  return null
}

/** The reason an OpenCode board entry at this address is unusable as it is (no `type: "remote"`), or null. */
function opencodeUntypedReason(
  file: string,
  doc: Record<string, unknown> | null,
  url: string,
): string | null {
  const board = doc ? opencodeBoard(doc) : null
  // A local server (a command) under the board's name is another server, which the board leaves alone.
  if (board && (board.type === 'local' || board.command !== undefined))
    return `${file} has a local server (a command) under the board's name, which is not this board's entry, so the board did not change it. Rename or remove it there, then press Connect again.`
  if (!board || board.type === 'remote') return null
  const atThisAddress = board.url === url
  if (!atThisAddress && !(typeof board.url === 'string' && ownOtherAddresses(url).includes(board.url)))
    return null
  const where = atThisAddress ? 'at this address' : 'at another address this board serves'
  return `${file} has the board's entry ${where} without "type": "remote", so OpenCode would not use it as the board's server. Set its type to "remote", or remove that entry, then press Connect again.`
}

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
  // An opencode.json whose mcp is not an object is not rewritten: the board would replace that value.
  const notObject = client === 'opencode' ? opencodeMcpNotObject(file, read.doc) : null
  if (notObject) return { status: 'failed', at, reason: notObject, file }
  // The CLI must start here before its entry is called connected: the status line says the same.
  const started = await cliStarts(client)
  if (started) return { status: 'failed', at, reason: started.reason }
  // An entry at the board's other own address is replaced (the address was switched), so it is read at its own address.
  const held = entryAddress(client, url, read.doc)
  const replaces = held !== url
  const entry = entryIn(client, held, read.doc)
  // OpenCode also reads opencode.jsonc beside this file, and its document wins: a board entry there at another
  // address is reported here, not left for OpenCode to use.
  if (client === 'opencode') {
    const sibling = await opencodeSibling(file, url)
    if (sibling.state === 'refused')
      return { status: 'failed', at, reason: sibling.reason, file: sibling.file }
    // A live entry there is the one OpenCode uses already: nothing is written, and no second token is made.
    if (sibling.state === 'live') return { status: 'already', at, file: file.replace(/\.json$/, '.jsonc') }
    // Only then, with no live .jsonc entry in use, does the file's own entry have to name the remote type.
    const untyped = opencodeUntypedReason(file, read.doc, url)
    if (untyped) return { status: 'failed', at, reason: untyped, file }
  }
  if (entry === 'connected' && entryTokenLive(client, read.doc) && !replaces)
    return { status: 'already', at, file }
  if (entry === 'other' && !replaces)
    return { status: 'failed', at, reason: OTHER_ADDRESS(client, file), file }
  // The CLI check took a moment: a file that changed meanwhile is not written over with the text read before.
  const again = await readConfig(file, client)
  if (again.text !== read.text)
    return {
      status: 'failed',
      at,
      file,
      reason: `${file} changed while the board checked ${CLI_LABEL[client]}, so it was not written. Press Connect again.`,
    }
  // The board's headers in a table of their own are not rewritten by the board: the same answer as the status gives,
  // decided before anything is minted or written.
  const headersTable = client === 'codex' ? codexHeadersTableReason(file, read.text, entry, read.doc) : null
  if (headersTable) return { status: 'failed', at, file, reason: headersTable }
  // The refusal Connect gives for this file's shape is decided before a token is minted, as the status decides it.
  const shape = client === 'codex' ? codexWriteRefusal(file, read.text, read.doc, url) : null
  if (shape) return { status: 'failed', at, file, reason: shape }
  const minted = mintAgentToken(name)
  const token = minted.token
  const text =
    client === 'codex'
      ? withCodexEntry(read.text, url, token, read.doc)
      : withOpencodeEntry(read.doc ?? {}, url, token)
  if (text === null) {
    // Nothing was minted for a file that was not written.
    revokeAgentToken(minted.id)
    return {
      status: 'failed',
      at,
      file,
      reason: `The board's entry in ${file} has headers this board cannot read safely, so it did not change the file. Edit its http_headers there, or remove the entry, then press Connect again.`,
    }
  }
  if (client === 'codex' && !codexChangeOk(read.doc ?? {}, text, url, token)) {
    revokeAgentToken(minted.id)
    return {
      status: 'failed',
      at,
      file,
      reason: notOneEntry(file),
    }
  }
  // The tokens the entry carried are replaced by this one: every live one is revoked, so the entry has one live token.
  const previous = entryAuthorizations(client, read.doc)
  try {
    await writeWhole(file, text)
  } catch (err) {
    revokeAgentToken(minted.id)
    throw err
  }
  for (const bearer of previous) {
    const replaced = bearer === null ? null : agentTokenOf(db.$client, bearer)
    if (replaced && replaced.scope === 'full') revokeAgentToken(replaced.id)
  }
  return { status: 'connected', at, file }
}

/**
 * The writes of this process, one after another: a second press finds the first one's entry, not a second write,
 * and a Turn on cannot land between a connect's read and its write.
 */
let inLine: Promise<unknown> = Promise.resolve()

function queued<T>(task: () => Promise<T>): Promise<T> {
  const run = inLine.then(task)
  inLine = run.catch(() => {})
  return run
}

/**
 * Registers the board's MCP server with `client`'s CLI on this machine, its token named `name`. Answers connected,
 * already, or failed with the reason and the next step.
 */
export function connectMcp(
  client: AgentClient,
  name: string,
  boardUrl: BoardAddress,
  now = new Date(),
  home = os.homedir(),
): Promise<McpConnectResult> {
  return queued(async (): Promise<McpConnectResult> => {
    const at = now.toISOString()
    const url = `${boardUrl}/api/mcp`
    try {
      if (client === 'claude') return await connectClaude(url, name, at)
      return await connectFile(client, name, url, at, home)
    } catch (err) {
      // A claude that cannot start, or outlives its timeout: the runner's own message, which names no token, and
      // the step after it, as Codex's and OpenCode's messages already say.
      const said = (err as Error).message
      const next = !/press Connect again/.test(said) ? ' Then press Connect again.' : ''
      return { status: 'failed', at, reason: (said.endsWith('.') ? said : `${said}.`) + next }
    }
  })
}

/**
 * The state of the board's MCP server in `client`'s CLI on this machine, read without changing anything: the
 * Connect an agent page shows it before and after Connect.
 */
export async function mcpStatus(
  client: AgentClient,
  boardUrl: BoardAddress,
  home = os.homedir(),
): Promise<McpStatus> {
  const at = new Date().toISOString()
  const url = `${boardUrl}/api/mcp`
  if (client === 'claude') {
    try {
      const { entry } = await claudeEntry(url)
      return {
        client,
        at,
        cli: 'found',
        entry,
        ...(entry === 'other' ? { reason: OTHER_ADDRESS('claude') } : {}),
      }
    } catch (err) {
      const reason = (err as Error).message
      // A claude that did not answer in time is there but unread; one that cannot start is not installed.
      return {
        client,
        at,
        cli: /did not answer|could not run claude/.test(reason) ? 'unknown' : 'missing',
        entry: 'unknown',
        reason,
      }
    }
  }
  const file = client === 'codex' ? codexConfigFile(home) : opencodeConfigFile(home)
  const read = await readConfig(file, client)
  const problem = await cliStarts(client)
  // A CLI that is there but cannot start is not missing: its reason says what to check, as the config's own does.
  const cli = problem === null ? 'found' : problem.missing ? 'missing' : 'unknown'
  if (read.reason) return { client, at, cli, entry: 'unknown', file, reason: read.reason }
  if (problem && !problem.missing) return { client, at, cli, entry: 'unknown', file, reason: problem.reason }
  const notObject = client === 'opencode' ? opencodeMcpNotObject(file, read.doc) : null
  if (notObject) return { client, at, cli, entry: 'unknown', file, reason: notObject }
  // OpenCode's opencode.jsonc, when it holds the board's entry, is the one in use: the state is that entry's.
  const sibling = client === 'opencode' ? await opencodeSibling(file, url) : { state: 'none' as const }
  if (sibling.state === 'refused')
    return { client, at, cli, entry: 'unknown', file: sibling.file, reason: sibling.reason }
  if (sibling.state === 'live')
    return {
      client,
      at,
      cli,
      entry: 'connected',
      file: file.replace(/\.json$/, '.jsonc'),
      ...(problem ? { reason: problem.reason } : {}),
    }
  // The entry at the board's other own address reads as the board's, as Connect reads it.
  const held = entryAddress(client, url, read.doc)
  const entry =
    entryIn(client, held, read.doc) === 'connected' && !entryTokenLive(client, read.doc)
      ? 'stale'
      : entryIn(client, held, read.doc)
  const untyped = client === 'opencode' ? opencodeUntypedReason(file, read.doc, url) : null
  if (untyped) return { client, at, cli, entry: 'unknown', file, reason: untyped }
  const headersTable = client === 'codex' ? codexHeadersTableReason(file, read.text, entry, read.doc) : null
  if (headersTable) return { client, at, cli, entry: 'unknown', file, reason: headersTable }
  // Connect refuses a rewrite of some shapes: the status gives the same refusal, so the page never says "press Connect"
  // for a file Connect will not change.
  if (
    client === 'codex' &&
    entry !== 'other' &&
    !(entry === 'connected' && entryTokenLive(client, read.doc))
  ) {
    const refusal = codexWriteRefusal(file, read.text, read.doc, url)
    if (refusal) return { client, at, cli, entry: 'unknown', file, reason: refusal }
  }
  // Another address is said with the file, as Connect says it.
  const reason = entry === 'other' ? OTHER_ADDRESS(client, file) : problem?.reason
  return { client, at, cli, entry, file, ...(reason ? { reason } : {}) }
}

/** The `subagent_depth` the board turns OpenCode's multilevel delegation on with (the value the Command snippet shows). */
export const OPENCODE_DELEGATION_DEPTH = 2

/**
 * Turns on OpenCode's multilevel delegation in its global opencode.json: `experimental.subagent_depth` is set, the
 * rest of the file kept. A file the board cannot rewrite (not JSON, or with comments) is left alone, with the reason.
 */
type TurnOnResult = { file: string; changed: boolean; reason?: string }

export function turnOnOpencodeDelegation(
  home = os.homedir(),
  depth = OPENCODE_DELEGATION_DEPTH,
): Promise<TurnOnResult> {
  return queued(() => turnOnNow(home, depth))
}

async function turnOnNow(home: string, depth: number): Promise<TurnOnResult> {
  const file = opencodeConfigFile(home)
  const read = await readConfig(file, 'opencode')
  // The same refusals as Connect's, with the step that applies here: this button is Turn on.
  if (read.reason)
    return { file, changed: false, reason: read.reason.replace('press Connect again', 'press Turn on again') }
  const doc = read.doc ?? {}
  if (doc.experimental !== undefined && !isRecord(doc.experimental))
    return {
      file,
      changed: false,
      reason: `${file} has an experimental setting that is not an object, so the board did not change it. Fix it, then press Turn on again.`,
    }
  const experimental = isRecord(doc.experimental) ? doc.experimental : {}
  if (experimental.subagent_depth === depth) return { file, changed: false }
  const next = {
    $schema: 'https://opencode.ai/config.json',
    ...doc,
    experimental: { ...experimental, subagent_depth: depth },
  }
  try {
    await writeWhole(file, `${JSON.stringify(next, null, 2)}\n`)
  } catch (err) {
    const said = (err as Error).message
    return {
      file,
      changed: false,
      reason: `${said.endsWith('.') ? said : `${said}.`} Fix it, then press Turn on again.`,
    }
  }
  return { file, changed: true }
}
