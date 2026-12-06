import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { db } from '#/db'
import type { AgentClient } from '#/lib/constants'
import { config } from './config'
import { runClaudeCommand } from './claude'
import { agentTokenOf } from './credentials'
import { parseJsonc } from './opencodeConfig'
import { mintAgentToken, revokeAgentToken } from './tokens'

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
      `Remove it with the scope claude mcp get ${NAME} shows: claude mcp remove ${NAME} --scope <that scope>, then connect again.`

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

/** The end index (after the closing quote) of the TOML string that opens at `i`, or -1 when it does not close on the line. */
function tomlStringEnd(s: string, i: number): number {
  const quote = s[i]
  for (let j = i + 1; j < s.length; j++) {
    if (quote === '"' && s[j] === '\\') {
      j++
      continue
    }
    if (s[j] === quote) return j + 1
    if (s[j] === '\n' || s[j] === '\r') return -1
  }
  return -1
}

/**
 * The pairs of a TOML inline table that starts at `open` (its `{`), each as its key and its raw text, read with
 * TOML's string rules (escapes, literal strings, quoted keys of any characters). Null when a pair is not read whole,
 * so the table is never rewritten from a guess.
 */
function tomlInlinePairs(
  text: string,
  open: number,
): { pairs: { key: string; raw: string }[]; end: number } | null {
  const pairs: { key: string; raw: string }[] = []
  let i = open + 1
  const skip = () => {
    while (i < text.length && (text[i] === ' ' || text[i] === '\t')) i++
  }
  for (;;) {
    skip()
    if (text[i] === '}') return { pairs, end: i + 1 }
    const start = i
    let key: string
    if (text[i] === '"' || text[i] === "'") {
      const end = tomlStringEnd(text, i)
      if (end < 0) return null
      key = text.slice(i + 1, end - 1)
      i = end
    } else {
      const bare = /^[A-Za-z0-9_-]+/.exec(text.slice(i))
      if (!bare) return null
      key = bare[0]
      i += key.length
    }
    skip()
    if (text[i] !== '=') return null
    i++
    skip()
    if (text[i] !== '"' && text[i] !== "'") return null
    const vend = tomlStringEnd(text, i)
    if (vend < 0) return null
    i = vend
    pairs.push({ key, raw: text.slice(start, i).trim() })
    skip()
    if (text[i] === ',') {
      i++
      continue
    }
    if (text[i] === '}') return { pairs, end: i + 1 }
    return null
  }
}

/** A table of another MCP server in Codex: `[mcp_servers.other]`, a simple name. */
/** Whether a header's text names the board once its \uXXXX escapes are read. */
function unescapedBoard(line: string): boolean {
  return /^\s*\[\[?\s*mcp_servers\s*\.\s*board\s*[.\]]/.test(decodeBasic(line))
}

/** A table header whose first name is mcp_servers (quoted or not): another server's, or the board's. */
const MCP_SERVERS_HEADER = /^\s*\[\[?\s*["']?mcp_servers["']?\s*[.\]]/

/** The brackets a line opens less the ones it closes, outside strings and after a comment. */
function bracketBalance(line: string): number {
  const bare = line.replace(/"(?:\\.|[^"\\])*"|'[^']*'/g, '""').replace(/#.*$/, '')
  return (bare.match(/\[/g) ?? []).length - (bare.match(/\]/g) ?? []).length
}

/**
 * Whether a JSON document holds a number JSON would not keep exactly: more than 15 digits, or an exponent. Strings
 * are not numbers and are left out of the test.
 */
function lossyNumber(json: string): boolean {
  const outside = json.replace(/"(?:\\.|[^"\\])*"/g, '""')
  return [...outside.matchAll(/(?<![\w.])[-+]?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?(?![\w.])/g)].some(
    (m) => /[eE]/.test(m[0]) || m[0].replace(/\D/g, '').length > 15,
  )
}

/** A bare TOML value: a boolean, a number (decimal, hex, octal, binary, float, inf, nan), or a date or time. */
const BARE_VALUE =
  /^(?:true|false|[+-]?(?:inf|nan)|[+-]?\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d[\d_]*)?|0x[0-9a-fA-F_]+|0o[0-7_]+|0b[01_]+|\d{4}-\d{2}-\d{2}(?:[Tt ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[Zz]|[+-]\d{2}:\d{2})?)?|\d{2}:\d{2}:\d{2}(?:\.\d+)?)$/

const CODEX_OTHER_HEADER =
  /^\s*\[\s*mcp_servers\s*\.\s*(?!(?:board|"board"|'board')\s*[.\]])(?:[A-Za-z0-9_-]+|"(?:\\.|[^"\\])*"|'[^']*')(?:\s*\.\s*(?:[A-Za-z0-9_-]+|"(?:\\.|[^"\\])*"|'[^']*'))*\s*\]\s*(?:#[^\r\n]*)?\r?$/

/** A table header line, and only that: a nested array's element (`["x"],`) is not one. */
const TABLE_HEADER_LINE = /^\s*\[\[?(?:"(?:\\.|[^"\\])*"|'[^']*'|[^[\]"'])+\]\]?\s*(?:#[^\r\n]*)?\r?$/

/** One TOML value, key or header as the scanner reads it: the decoded segments of a dotted name. */
type TomlHeader = { path: string[]; array: boolean }
type TomlKey = { table: string[]; key: string[] }
type TomlScan = { ok: boolean; headers: TomlHeader[]; keys: TomlKey[]; multiline: boolean }

/** A basic string's raw text decoded with TOML's escapes (\b \t \n \f \r \" \\ \uXXXX \UXXXXXXXX). */
function decodeBasic(raw: string): string {
  return raw.replace(/\\(u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|.)/g, (_, esc: string) => {
    if (esc[0] === 'u' || esc[0] === 'U') return String.fromCodePoint(parseInt(esc.slice(1), 16))
    const map: Record<string, string> = { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', '"': '"', '\\': '\\' }
    return map[esc] ?? esc
  })
}

/**
 * Scans a TOML document the way the TOML rules read it: strings (basic, literal, and their multi-line forms with
 * escapes), comments, table headers, dotted keys and values. It answers the table and key paths, whether a
 * multi-line string is in it, and whether it reads whole (`ok`): a table or a key defined twice, a table extended
 * after a value or a dotted key defined it, and a bare value that is not a TOML value make it not whole.
 */
function tomlScan(text: string): TomlScan {
  const out: TomlScan = { ok: true, headers: [], keys: [], multiline: false }
  const n = text.length
  // A byte order mark is not part of the document.
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0
  // What each path is defined as: a table header, a dotted key's implicit table, an array of tables, or a value.
  const defined = new Map<string, 'header' | 'dotted' | 'array' | 'value' | 'implicit'>()
  const id = (path: string[]) => path.join('\u0000')
  let section = 0
  const seenKeys = new Set<string>()
  const spaces = () => {
    while (i < n && (text[i] === ' ' || text[i] === '\t')) i++
  }
  const endOfLine = (): boolean => {
    spaces()
    if (text[i] === '#') while (i < n && text[i] !== '\n') i++
    return i >= n || text[i] === '\n' || text[i] === '\r'
  }
  /** The string that opens at `at`: the index after its closing delimiter, or -1 when it does not close. */
  const stringEnd = (at: number): number => {
    const q = text[at]
    if (text.startsWith(q.repeat(3), at)) {
      out.multiline = true
      for (let j = at + 3; j < n; j++) {
        if (q === '"' && text[j] === '\\') {
          j++
          continue
        }
        if (text.startsWith(q.repeat(3), j)) {
          // Up to two more quotes are content: the closing three are the last of the run.
          let end = j + 3
          while (text[end] === q && end - j < 5) end++
          return end
        }
      }
      return -1
    }
    for (let j = at + 1; j < n; j++) {
      if (q === '"' && text[j] === '\\') {
        j++
        continue
      }
      if (text[j] === q) return j + 1
      if (text[j] === '\n' || text[j] === '\r') return -1
    }
    return -1
  }
  /** A dotted key at i: its decoded segments, or null when it is not a key. */
  const keyPath = (): string[] | null => {
    const segs: string[] = []
    for (;;) {
      spaces()
      if (text[i] === '"' || text[i] === "'") {
        const end = stringEnd(i)
        if (end < 0 || text.startsWith(text[i].repeat(3), i)) return null
        const raw = text.slice(i + 1, end - 1)
        segs.push(text[i] === '"' ? decodeBasic(raw) : raw)
        i = end
      } else {
        const bareKey = /[A-Za-z0-9_-]+/y
        bareKey.lastIndex = i
        const bare = bareKey.exec(text)
        if (!bare) return null
        segs.push(bare[0])
        i += bare[0].length
      }
      spaces()
      if (text[i] !== '.') return segs
      i++
    }
  }
  /** A value at i: a string, an array or an inline table (which may span lines in an array), or a bare value. */
  const value = (): boolean => {
    const c = text[i]
    if (c === '"' || c === "'") {
      const end = stringEnd(i)
      if (end < 0) return false
      i = end
      return true
    }
    if (c === '[' || c === '{') {
      let depth = 0
      while (i < n) {
        const d = text[i]
        if (d === '"' || d === "'") {
          const end = stringEnd(i)
          if (end < 0) return false
          i = end
          continue
        }
        if (d === '#') {
          while (i < n && text[i] !== '\n') i++
          continue
        }
        if (d === '\n' && c === '{') return false
        if (d === '[' || d === '{') depth++
        if (d === ']' || d === '}') {
          depth--
          if (depth === 0) {
            i++
            return true
          }
        }
        i++
      }
      return false
    }
    const start = i
    while (i < n && !/[\n\r#,\]}]/.test(text[i])) i++
    return BARE_VALUE.test(text.slice(start, i).trim())
  }
  /** Defines `path` as `kind`: a path already defined that way (or under a value) is not TOML. */
  const define = (path: string[], kind: 'header' | 'dotted' | 'array' | 'value'): boolean => {
    for (let k = 1; k < path.length; k++) if (defined.get(id(path.slice(0, k))) === 'value') return false
    const was = defined.get(id(path))
    // A table a longer header implied is still open to a header, but not to an array of tables or a value.
    const clash =
      was === 'implicit'
        ? kind === 'array' || kind === 'value'
        : was !== undefined &&
          !(kind === 'dotted' && was === 'dotted') &&
          !(kind === 'array' && was === 'array')
    if (clash) return false
    for (let k = 1; k < path.length; k++)
      if (!defined.has(id(path.slice(0, k)))) defined.set(id(path.slice(0, k)), 'implicit')
    defined.set(id(path), kind)
    return true
  }
  let table: string[] = []
  while (i < n) {
    const c = text[i]
    if (c === ' ' || c === '\t' || c === '\r' || c === '\n') {
      i++
      continue
    }
    if (c === '#') {
      while (i < n && text[i] !== '\n') i++
      continue
    }
    if (c === '[') {
      const array = text[i + 1] === '['
      i += array ? 2 : 1
      const path = keyPath()
      if (path === null) return { ...out, ok: false }
      spaces()
      if (array) {
        if (text[i] !== ']' || text[i + 1] !== ']') return { ...out, ok: false }
        i += 2
      } else {
        if (text[i] !== ']') return { ...out, ok: false }
        i++
      }
      // An array of tables starts a new entry: the tables under it are defined afresh for that entry.
      if (array) {
        for (const k of defined.keys()) if (k.startsWith(id(path) + '\u0000')) defined.delete(k)
        if (!define(path, 'array')) return { ...out, ok: false }
      } else if (!define(path, 'header')) return { ...out, ok: false }
      out.headers.push({ path, array })
      table = path
      section++
      if (!endOfLine()) return { ...out, ok: false }
      continue
    }
    const key = keyPath()
    if (key === null) return { ...out, ok: false }
    spaces()
    if (text[i] !== '=') return { ...out, ok: false }
    i++
    spaces()
    const full = [...table, ...key]
    // The implicit tables of a dotted key, then the key itself.
    for (let k = 1; k < key.length; k++)
      if (!define([...table, ...key.slice(0, k)], 'dotted')) return { ...out, ok: false }
    const keyId = [String(section), ...full].join('\u0000')
    if (seenKeys.has(keyId)) return { ...out, ok: false }
    seenKeys.add(keyId)
    if (!define(full, 'value')) return { ...out, ok: false }
    out.keys.push({ table, key })
    if (!value()) return { ...out, ok: false }
    if (!endOfLine()) return { ...out, ok: false }
  }
  return out
}

/**
 * Whether a Codex document, as the board would write it, has exactly one board table (plain, with its url and its
 * headers once each) and nothing else that names the board's entry. Used before a write: a file that does not
 * come out this way is not written.
 */
function codexStructureOk(text: string): boolean {
  const scan = tomlScan(text)
  if (!scan.ok || scan.multiline) return false
  const board = (path: string[]) => path.length === 2 && path[0] === 'mcp_servers' && path[1] === NAME
  const boardHeaders = scan.headers.filter((h) => h.path[0] === 'mcp_servers' && h.path[1] === NAME)
  if (boardHeaders.length !== 1 || boardHeaders[0].array || !board(boardHeaders[0].path)) return false
  let urls = 0
  let headers = 0
  for (const { table, key } of scan.keys) {
    const full = [...table, ...key]
    if (full[0] === 'mcp_servers' && full[1] === NAME && !board(table)) return false
    if (board(table)) {
      if (key.length !== 1) return false
      if (key[0] === 'url') urls++
      if (key[0] === 'http_headers') headers++
    }
  }
  return urls === 1 && headers === 1
}

/**
 * Whether a Codex config is in a shape the board reads and rewrites: the board's entry is one plain table (a
 * header, then key = value lines), and nothing else in the file names the board or `mcp_servers` in a form the
 * board does not read (a dotted key, an inline table, a quoted segment, a multi-line value). Null when it is;
 * otherwise what the board found. Other servers' plain tables and the rest of the file are not looked at.
 */
function codexShapeProblem(text: string): string | null {
  const scan = tomlScan(text)
  if (!scan.ok) return 'is not valid TOML the board can read.'
  if (scan.multiline) return 'has a multi-line string the board does not read.'
  const lines = text.split('\n').map((line) => line.replace(/\r$/, ''))
  if (lines.filter((line) => CODEX_BOARD_HEADER.test(line)).length > 1) return 'has two tables for the board.'
  let inBoard = false
  // The brackets of a multi-line array still open: its lines are value, never a table header.
  let open = 0
  for (const line of lines) {
    if (open > 0) {
      if (inBoard) return 'has a multi-line value in the board table the board does not read.'
      open += bracketBalance(line)
      continue
    }
    if (line.trim() === '' || /^\s*#/.test(line)) continue
    if (TABLE_HEADER_LINE.test(line)) {
      inBoard = CODEX_BOARD_HEADER.test(line) || CODEX_BOARD_SUB.test(line)
      if (
        !inBoard &&
        MCP_SERVERS_HEADER.test(line) &&
        (unescapedBoard(line) || (!/^\s*\[\[/.test(line) && !CODEX_OTHER_HEADER.test(line)))
      )
        return 'names the board in a table header the board does not read.'
      continue
    }
    if (inBoard) {
      if (!/^\s*(?:"[^"]*"|'[^']*'|[A-Za-z0-9_-]+)\s*=/.test(line))
        return 'has a value in the board table the board does not read.'
      if (/^\s*["']?(?:command|args|env|cwd)["']?\s*=/.test(line))
        return "has a command for the board, so it is not this board's entry, and the board leaves it alone."
      if (bracketBalance(line) !== 0)
        return 'has a multi-line value in the board table the board does not read.'
      continue
    }
    // Outside the board's table, only a key that names the board is the board's: mcp_servers as the key, or the board dotted.
    if (/^\s*["']?mcp_servers["']?\s*[.=]/.test(line) || /^\s*["']?board["']?\s*\./.test(line))
      return 'names the board in a key the board does not read.'
    open += bracketBalance(line)
  }
  return null
}

/** The header of the board's table in TOML: the bare key, a quoted one, spaces, and a comment after it. */
const CODEX_BOARD_HEADER = /^\s*\[\s*mcp_servers\s*\.\s*(?:board|"board"|'board')\s*\]\s*(?:#[^\r\n]*)?\r?$/

/** The line range of the board's table in a Codex config (header to the next table), or null when there is none. */
function codexBoardRange(lines: string[]): { start: number; end: number } | null {
  const start = lines.findIndex((line) => CODEX_BOARD_HEADER.test(line))
  if (start < 0) return null
  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    if (/^\s*\[/.test(lines[i])) {
      end = i
      break
    }
  }
  return { start, end }
}

/** The board's table in a Codex config, from its header to the next table; null when absent. */
function codexBoardTable(text: string): string | null {
  const lines = text.split('\n')
  const range = codexBoardRange(lines)
  return range ? lines.slice(range.start + 1, range.end).join('\n') : null
}

/** The url a table sets, quoted either way. */
const urlOf = (table: string): string | null => {
  const found = /^\s*["']?url["']?\s*=\s*(?:"([^"]*)"|'([^']*)')/m.exec(table)
  return found ? (found[1] ?? found[2] ?? null) : null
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
  const bearer = typeof values[0] === 'string' ? /^Bearer\s+(.+)$/.exec(values[0])?.[1] : undefined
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
    const problem = codexShapeProblem(text)
    return problem
      ? {
          text,
          doc: null,
          reason: `${file} ${problem} The board did not change it. Edit the board's MCP entry there, or remove it, then press Connect again.`,
        }
      : { text, doc: null }
  }
  // A UTF-8 byte order mark is not a comment, and not part of the JSON.
  const bare = text.replace(/^﻿/, '')
  if (bare.trim() === '') return { text, doc: {} }
  // A JSON number longer than a double keeps no exact value: the document is not rewritten from it.
  if (lossyNumber(bare))
    return {
      text,
      doc: null,
      reason: `${file} has a number too long for the board to keep exactly, so it did not change the file. Fix that number, then press Connect again.`,
    }
  try {
    const doc = JSON.parse(bare) as unknown
    if (!isRecord(doc))
      return {
        text,
        doc: null,
        reason: `${file} is not a JSON object, so the board did not change it. Fix the file, then press Connect again.`,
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

/** A table under the board's table in Codex: `[mcp_servers.board.http_headers]` and the like. */
const CODEX_BOARD_SUB = /^\s*\[\s*mcp_servers\s*\.\s*(?:board|"board"|'board')\s*\.[^\]]*\]/

/** Whether the board's headers are in a table of their own, which the board does not rewrite. */
function codexHasBoardSubtable(text: string): boolean {
  return text.split('\n').some((line) => CODEX_BOARD_SUB.test(line))
}

/** The board's table and every table under it, as text: where its keys and headers are. */
function codexBoardAll(text: string): string | null {
  if (codexBoardRange(text.split('\n')) === null) return null
  const out: string[] = []
  let inBoard = false
  for (const line of text.split('\n')) {
    if (/^\s*\[/.test(line)) inBoard = CODEX_BOARD_HEADER.test(line) || CODEX_BOARD_SUB.test(line)
    if (inBoard) out.push(line)
  }
  return out.join('\n')
}

/**
 * The Authorization header values the board's entry in a CLI's file carries, in file order, each as its Bearer token
 * (null for a value that is not one). Any letter case of the name counts; another header that only ends in
 * "authorization" (X-Authorization) does not.
 */
function entryAuthorizations(
  client: 'codex' | 'opencode',
  text: string,
  doc: Record<string, unknown> | null,
): (string | null)[] {
  const bearerOf = (value: unknown): string | null => {
    const found = typeof value === 'string' ? /^Bearer\s+(.+)$/.exec(value) : null
    return found ? found[1] : null
  }
  if (client === 'codex') {
    const table = codexBoardAll(text)
    if (table === null) return []
    // A comment (a whole line, or the end of a line after a value) is not a header the board sends: a `#` outside a
    // quoted string starts one.
    const live = table
      .split('\n')
      .map((line) => {
        let quote: string | null = null
        for (let i = 0; i < line.length; i++) {
          const c = line[i]!
          if (quote !== null) {
            if (c === '\\' && quote === '"') i++
            else if (c === quote) quote = null
          } else if (c === '"' || c === "'") quote = c
          else if (c === '#') return line.slice(0, i)
        }
        return line
      })
      .join('\n')
    return [...live.matchAll(/(?<![\w-])["']?authorization["']?\s*=\s*(["'])([^"']*)\1/gi)].map((m) =>
      bearerOf(m[2]),
    )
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
function entryBearer(
  client: 'codex' | 'opencode',
  text: string,
  doc: Record<string, unknown> | null,
): string | null {
  const all = entryAuthorizations(client, text, doc)
  return all.length === 1 ? all[0] : null
}

/** Whether the board's entry carries a token that still signs in: a revoked, expired or missing one does not. */
function entryTokenLive(
  client: 'codex' | 'opencode',
  text: string,
  doc: Record<string, unknown> | null,
): boolean {
  const bearer = entryBearer(client, text, doc)
  const hit = bearer === null ? null : agentTokenOf(db.$client, bearer)
  return hit !== null && hit.scope === 'full'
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
    const address = urlOf(table)
    if (address === null) return 'none'
    if (address !== url) return 'other'
    return /^\s*["']?enabled["']?\s*=\s*false\b/m.test(table) ? 'disabled' : 'connected'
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
function withCodexEntry(text: string, url: string, token: string): string | null {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.split('\n')
  const range = codexBoardRange(lines)
  if (range) {
    const body = lines.slice(range.start + 1, range.end)
    // The headers the entry had besides Authorization are kept as written, and so are its other keys.
    const bodyText = body.join('\n')
    const at = /^\s*["']?http_headers["']?\s*=\s*\{/m.exec(bodyText)
    let others: string[] = []
    if (at) {
      const open = at.index + at[0].length - 1
      const read = tomlInlinePairs(bodyText, open)
      if (read === null) return null
      others = read.pairs.filter((pair) => !/^authorization$/i.test(pair.key)).map((pair) => pair.raw)
    }
    const headers = [`Authorization = "Bearer ${token}"`, ...others].join(', ')
    // The header line stays as it was, its comment included.
    const header = lines[range.start].replace(/\r$/, '')
    const table = [header, `url = "${url}"`, `http_headers = { ${headers} }`].map(
      (line) => line + (eol === '\r\n' ? '\r' : ''),
    )
    const kept = body.filter((line) => !/^\s*["']?(?:url|enabled|http_headers)["']?\s*=/.test(line))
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

async function claudeEntry(url: string): Promise<McpEntry> {
  const got = await runClaudeCommand(['mcp', 'get', NAME])
  if (got.code !== 0) return 'none'
  // The address is the URL line's, whole: a longer address that contains the board's is another one.
  const address = /^\s*URL:\s*(\S+)/m.exec(got.stdout)?.[1]
  if (address !== url) return 'other'
  // Only the user scope is the board's to write and to read as connected: a project or local entry at this
  // address is another one, reported as such (the scope claude prints says which).
  const scope = /^\s*Scope:\s*(.+)$/m.exec(got.stdout)?.[1]
  if (scope !== undefined && !/\buser\b/i.test(scope)) return 'other'
  // claude prints the headers of the entry: without an agent token that signs in, the entry cannot sign in either.
  const bearer = /Authorization:\s*Bearer\s+(\S+)/.exec(got.stdout)
  const hit = bearer ? agentTokenOf(db.$client, bearer[1]) : null
  return hit !== null && hit.scope === 'full' ? 'connected' : 'stale'
}

async function connectClaude(url: string, name: string, at: string): Promise<McpConnectResult> {
  const entry = await claudeEntry(url)
  if (entry === 'connected') return { status: 'already', at }
  if (entry === 'other') return { status: 'failed', at, reason: OTHER_ADDRESS('claude') }
  // The token is minted first: a name the board refuses leaves the entry it found.
  const minted = mintAgentToken(name)
  const token = minted.token
  let removed = false
  if (entry === 'stale') {
    // Its token no longer signs in: the entry is removed, and added again below with the new token.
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
        reason: `claude could not remove the stale board entry (${redactToken(gone.stderr.trim(), token) || 'exit ' + gone.code}). Remove it with claude mcp remove ${NAME} --scope <the scope claude mcp get ${NAME} shows>, then press Connect again.`,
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
    if ((await claudeEntry(url).catch(() => 'none' as const)) === 'connected') return null
    revokeAgentToken(minted.id)
    throw removed
      ? new Error(
          `${(err as Error).message} The entry that was at this address was removed first, because its token no longer signed in: press Connect again to add it.`,
        )
      : err
  })
  if (added === null) return { status: 'connected', at }
  if (added.code !== 0) {
    // The entry may have gone in all the same; if it did, it signs in with this token and stays.
    if ((await claudeEntry(url).catch(() => 'none' as const)) === 'connected')
      return { status: 'connected', at }
    // Nothing went in with that token: it is revoked rather than left signing in.
    revokeAgentToken(minted.id)
    const said = `claude mcp add exited with ${added.code ?? added.signal}: ${added.stderr.trim()}`
    const note = removed
      ? ' The entry that was at this address was removed first, because its token no longer signed in: press Connect again to add it.'
      : ' Then press Connect again.'
    return { status: 'failed', at, reason: redactToken(said, token) + note }
  }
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
  if (!board || board.url !== url || board.type === 'remote') return null
  return `${file} has the board's entry at this address without "type": "remote", so OpenCode would not use it as the board's server. Set its type to "remote", or remove that entry, then press Connect again.`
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
  const entry = entryIn(client, url, read.text, read.doc)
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
  if (entry === 'connected' && entryTokenLive(client, read.text, read.doc))
    return { status: 'already', at, file }
  if (entry === 'other') return { status: 'failed', at, reason: OTHER_ADDRESS(client, file), file }
  if (client === 'codex' && codexHasBoardSubtable(read.text))
    return {
      status: 'failed',
      at,
      file,
      reason: `${file} has the board's headers in a table of their own, which the board does not rewrite, so it did not change it. Set its Authorization to a live token there, or remove that table, then press Connect again.`,
    }
  const problem = await cliStarts(client)
  if (problem) return { status: 'failed', at, reason: problem.reason }
  // The CLI check took a moment: a file that changed meanwhile is not written over with the text read before.
  const again = await readConfig(file, client)
  if (again.text !== read.text)
    return {
      status: 'failed',
      at,
      file,
      reason: `${file} changed while the board checked ${CLI_LABEL[client]}, so it was not written. Press Connect again.`,
    }
  const minted = mintAgentToken(name)
  const token = minted.token
  const text =
    client === 'codex' ? withCodexEntry(read.text, url, token) : withOpencodeEntry(read.doc ?? {}, url, token)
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
  if (client === 'codex' && !codexStructureOk(text ?? '')) {
    revokeAgentToken(minted.id)
    return {
      status: 'failed',
      at,
      file,
      reason: `The board could not check its change to ${file} as one board entry, so it did not change the file. Edit the board's MCP entry there, or remove it, then press Connect again.`,
    }
  }
  // The tokens the entry carried are replaced by this one: every live one is revoked, so the entry has one live token.
  const previous = entryAuthorizations(client, read.text, read.doc)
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
  boardUrl: string = config.boardUrl,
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
  boardUrl: string = config.boardUrl,
  home = os.homedir(),
): Promise<McpStatus> {
  const at = new Date().toISOString()
  const url = `${boardUrl}/api/mcp`
  if (client === 'claude') {
    try {
      return { client, at, cli: 'found', entry: await claudeEntry(url) }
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
  const entry =
    entryIn(client, url, read.text, read.doc) === 'connected' && !entryTokenLive(client, read.text, read.doc)
      ? 'stale'
      : entryIn(client, url, read.text, read.doc)
  const untyped = client === 'opencode' ? opencodeUntypedReason(file, read.doc, url) : null
  if (untyped) return { client, at, cli, entry: 'unknown', file, reason: untyped }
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
