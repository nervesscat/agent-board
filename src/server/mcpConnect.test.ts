import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BoardAddress } from './boardAddress'

// The db module opens SQLite at import; point it at a throwaway directory before anything loads it.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-mcp-'))
process.env.DATA_DIR = path.join(tmp, 'data')
// The board's home for the tests: the Codex and OpenCode files a route call writes land here, never the real ones.
const HOME = path.join(tmp, 'home')
process.env.HOME = HOME
process.env.USERPROFILE = HOME

const BOARD = 'http://board.test:47100' as BoardAddress
const URL = `${BOARD}/api/mcp`
// The name the page's name field gives the token (a random two-word one, never a CLI's name).
const NAME = 'green-whale'

// A fake `claude` CLI: it logs its argv (one JSON line per run) to LOG and answers `mcp get|add|remove` from
// STATE, a JSON file { registered: url | null, addFails: boolean }. It never touches a real configuration.
const FAKE = `
import fs from 'node:fs'
const LOG = ${JSON.stringify(path.join(tmp, 'claude.log'))}
const STATE = ${JSON.stringify(path.join(tmp, 'state.json'))}
const argv = process.argv.slice(2)
fs.appendFileSync(LOG, JSON.stringify(argv) + '\\n')
const state = JSON.parse(fs.readFileSync(STATE, 'utf8'))
const save = () => fs.writeFileSync(STATE, JSON.stringify(state))
if (argv[0] === 'mcp' && argv[1] === 'get') {
  if (state.registered)
    process.stdout.write(
      'board:\\n  Type: http\\n  URL: ' + state.registered + '\\n' +
        (state.scope ? '  Scope: ' + state.scope + '\\n' : '') +
        (state.header ? '  Headers:\\n    Authorization: ' + state.header + '\\n' : ''),
    )
  else { process.stderr.write('No MCP server found with name: board\\n'); process.exit(1) }
} else if (argv[0] === 'mcp' && argv[1] === 'remove') {
  state.registered = null; save()
} else if (argv[0] === 'mcp' && argv[1] === 'add') {
  if (state.addFails) { process.stderr.write('error: could not write ' + argv.join(' ') + '\\n'); process.exit(2) }
  state.registered = argv[argv.indexOf('board') + 1]; save()
  process.stdout.write('Added HTTP MCP server board\\n')
} else { process.stderr.write('unknown ' + argv.join(' ') + '\\n'); process.exit(9) }
`

let connectMcp: typeof import('./mcpConnect').connectMcp
let mcpStatus: typeof import('./mcpConnect').mcpStatus
let codexConfigFile: typeof import('./mcpConnect').codexConfigFile
let opencodeConfigFile: typeof import('./mcpConnect').opencodeConfigFile
let turnOnOpencodeDelegation: typeof import('./mcpConnect').turnOnOpencodeDelegation
let resetServedEntrance: typeof import('./config').resetServedEntrance
let tokens: typeof import('./tokens')
let config: typeof import('./config').config
let api: typeof import('./api').api
let guard: typeof import('./http').api
let savedBin: string
let savedArgs: string[]
const script = path.join(tmp, 'fake-claude.mjs')
const logFile = path.join(tmp, 'claude.log')
const stateFile = path.join(tmp, 'state.json')

const setState = (state: {
  registered: string | null
  addFails?: boolean
  header?: string
  scope?: string
}) => fs.writeFileSync(stateFile, JSON.stringify({ addFails: false, ...state }))
const runs = (): string[][] =>
  fs.existsSync(logFile)
    ? fs
        .readFileSync(logFile, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l) as string[])
    : []
const clearRuns = () => fs.rmSync(logFile, { force: true })

beforeAll(async () => {
  fs.writeFileSync(script, FAKE)
  ;({ connectMcp, mcpStatus, codexConfigFile, opencodeConfigFile, turnOnOpencodeDelegation } = await import(
    './mcpConnect'
  ))
  tokens = await import('./tokens')
  ;({ config, resetServedEntrance } = await import('./config'))
  ;({ api } = await import('./api'))
  ;({ api: guard } = await import('./http'))
  savedBin = config.claudeBin
  savedArgs = config.claudeArgs
  config.claudeBin = process.execPath
  config.claudeArgs = [script]
})

afterAll(() => {
  config.claudeBin = savedBin
  config.claudeArgs = savedArgs
})

afterEach(() => {
  vi.restoreAllMocks()
  clearRuns()
})

/** Every line a console method printed during `fn`, so a test can prove the token never reached a log. */
async function captured<T>(fn: () => Promise<T>): Promise<{ value: T; logged: string }> {
  const lines: string[] = []
  const spies = (['log', 'info', 'warn', 'error'] as const).map((m) =>
    vi.spyOn(console, m).mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(' '))
    }),
  )
  try {
    const value = await fn()
    return { value, logged: lines.join('\n') }
  } finally {
    for (const s of spies) s.mockRestore()
  }
}

/** The Bearer value the add run carried in its --header argument. */
function headerOf(argv: string[]) {
  const i = argv.indexOf('--header')
  return argv[i + 1]
}

describe('connecting the MCP server to Claude Code on this machine', () => {
  it('registers the server with a minted token, and never shows the token', async () => {
    setState({ registered: null })
    const before = tokens.listAgentTokens().length
    const { value, logged } = await captured(() => connectMcp('claude', NAME, BOARD))
    expect(value.status).toBe('connected')
    expect(Date.parse(value.at)).not.toBeNaN()
    expect(value).not.toHaveProperty('reason')

    const calls = runs()
    expect(calls.map((c) => c.slice(0, 2))).toEqual([
      ['mcp', 'get'],
      ['mcp', 'add'],
    ])
    const add = calls[1]
    expect(add).toEqual([
      'mcp',
      'add',
      '--transport',
      'http',
      '--scope',
      'user',
      'board',
      URL,
      '--header',
      expect.stringMatching(/^Authorization: Bearer .+$/),
    ])
    const token = headerOf(add).replace(/^Authorization: Bearer /, '')
    // The token is a real one the board issued, for the agent named as the page's field said.
    expect(tokens.listAgentTokens().map((t) => t.name)).toContain(NAME)
    expect(tokens.listAgentTokens().map((t) => t.name)).not.toContain('claude')
    expect(tokens.listAgentTokens().length).toBe(before + 1)
    expect(JSON.stringify(value)).not.toContain(token)
    expect(logged).not.toContain(token)
  })

  it('finds the server already registered at this address: changes nothing and mints nothing', async () => {
    setState({ registered: URL, header: `Bearer ${tokens.mintAgentToken('claude-live').token}` })
    const before = tokens.listAgentTokens().length
    const value = await connectMcp('claude', NAME, BOARD)
    expect(value.status).toBe('already')
    expect(runs().map((c) => c.slice(0, 2))).toEqual([['mcp', 'get']])
    expect(tokens.listAgentTokens().length).toBe(before)
  })

  it('leaves an entry named board at another address alone: fails with the reason, removes and adds nothing, mints nothing', async () => {
    const other = 'http://old.example:47100/api/mcp'
    setState({ registered: other })
    const before = tokens.listAgentTokens().length
    const value = await connectMcp('claude', NAME, BOARD)
    expect(value.status).toBe('failed')
    expect(value.reason).toBe(
      'Claude Code already has a board entry this board does not change (at another address, or in a scope other than user), so it was not changed. Remove it with the scope claude mcp get board shows: claude mcp remove board --scope <that scope>, then connect again.',
    )
    expect(runs().map((c) => c.slice(0, 2))).toEqual([['mcp', 'get']])
    expect(runs().some((c) => c.includes('remove'))).toBe(false)
    expect(runs().some((c) => c.includes('add'))).toBe(false)
    expect(JSON.parse(fs.readFileSync(stateFile, 'utf8')).registered).toBe(other)
    expect(tokens.listAgentTokens().length).toBe(before)
  })

  it('answers failed with claude stderr, the token cut out of it, when mcp add exits non-zero', async () => {
    setState({ registered: null, addFails: true })
    const { value, logged } = await captured(() => connectMcp('claude', NAME, BOARD))
    expect(value.status).toBe('failed')
    expect(value.reason).toContain('claude mcp add exited with 2')
    expect(value.reason).toContain('press Connect again')
    expect(value.reason).toContain('could not write')
    expect(value.reason).toContain('<token>')
    const token = headerOf(runs()[1]).replace(/^Authorization: Bearer /, '')
    expect(value.reason).not.toContain(token)
    expect(JSON.stringify(value)).not.toContain(token)
    expect(logged).not.toContain(token)
  })

  it('answers failed with the missing-tool hint when claude cannot be found', async () => {
    const bin = config.claudeBin
    config.claudeBin = path.join(tmp, 'no-such-claude-binary')
    try {
      const value = await connectMcp('claude', NAME, BOARD)
      expect(value.status).toBe('failed')
      expect(value.reason).toMatch(/claude/i)
      expect(value.reason).toMatch(/press Connect again\.$/)
    } finally {
      config.claudeBin = bin
    }
  })
})

describe('the MCP connect route', () => {
  const call = (headers: Record<string, string> = {}, body: unknown = { name: NAME }) =>
    guard(({ request }: { request: Request }) => api.handle(request, 'enrique'))({
      request: new Request('http://localhost/api/agent-setup/mcp/connect', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
      }),
    })

  it('is the human alone: an agent caller gets 403 and nothing runs', async () => {
    setState({ registered: null })
    const res = await call({ authorization: 'Bearer some-agent-token' })
    expect(res.status).toBe(403)
    expect(runs()).toEqual([])
  })
  it('names the token as the page sent it, and refuses a name no agent can go by: nothing runs', async () => {
    setState({ registered: null })
    const before = tokens.listAgentTokens().length
    const res = await call({}, { name: 'two words' })
    expect(res.status).toBe(400)
    expect(runs()).toEqual([])
    expect(tokens.listAgentTokens().length).toBe(before)
  })

  it('makes the token under the name it was sent, and answers the result without the token', async () => {
    setState({ registered: null })
    const res = await call({}, { name: 'steam-engine' })
    expect(res.status).toBe(200)
    const answer = await res.text()
    expect(JSON.parse(answer).status).toBe('connected')
    expect(tokens.listAgentTokens().map((t) => t.name)).toContain('steam-engine')
    const token = headerOf(runs()[1]).replace(/^Authorization: Bearer /, '')
    expect(answer).not.toContain(token)
  })
})

// --- Codex and OpenCode: a fake CLI that starts (answers --version), and the files they keep ---

const FAKE_STARTS = path.join(tmp, 'fake-cli-starts.mjs')
const NO_SUCH_CLI = path.join(tmp, 'no-such-cli')
let savedCodex: { bin: string; args: string[] }
let savedOpencode: { bin: string; args: string[] }
let freshHomes = 0
/** A home of its own for one test: nothing of an earlier one is there. */
const freshHome = () => path.join(tmp, `home-${++freshHomes}`)
const codexFile = (home: string) => path.join(home, '.codex', 'config.toml')
const opencodeFile = (home: string) => path.join(home, '.config', 'opencode', 'opencode.json')

beforeAll(() => {
  fs.writeFileSync(FAKE_STARTS, 'process.exit(0)\n')
  savedCodex = { bin: config.codexBin, args: config.codexArgs }
  savedOpencode = { bin: config.opencodeBin, args: config.opencodeArgs }
})

afterEach(() => {
  Object.assign(config, { codexBin: savedCodex.bin, codexArgs: savedCodex.args })
  Object.assign(config, { opencodeBin: savedOpencode.bin, opencodeArgs: savedOpencode.args })
  delete process.env.CODEX_HOME
  delete process.env.XDG_CONFIG_HOME
})

/** The CLI starts here (codex and opencode both), or it is not installed. */
const installed = (on: boolean) => {
  Object.assign(config, {
    codexBin: on ? process.execPath : NO_SUCH_CLI,
    codexArgs: on ? [FAKE_STARTS] : [],
    opencodeBin: on ? process.execPath : NO_SUCH_CLI,
    opencodeArgs: on ? [FAKE_STARTS] : [],
  })
}

const tokenNamed = (name: string) => tokens.listAgentTokens().filter((t) => t.name === name).length

describe('Codex: the board entry in its config.toml', () => {
  it('writes the entry with a minted token under the name, keeps the rest of the file, and says where', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(
      codexFile(home),
      'model = "gpt-5"\n\n[mcp_servers.other]\nurl = "https://other.example/mcp"\n',
    )
    const before = tokens.listAgentTokens().length
    const named = tokenNamed(NAME)
    const { value, logged } = await captured(() => connectMcp('codex', NAME, BOARD, new Date(), home))
    expect(value.status).toBe('connected')
    expect(value.file).toBe(codexFile(home))
    const text = fs.readFileSync(codexFile(home), 'utf8')
    expect(text.startsWith('model = "gpt-5"')).toBe(true)
    expect(text).toContain('[mcp_servers.other]')
    const token = /Authorization = "Bearer ([^"]+)"/.exec(text)![1]
    expect(text).toContain(
      `[mcp_servers.board]\nurl = "${URL}"\nhttp_headers = { Authorization = "Bearer ${token}" }`,
    )
    expect(tokens.listAgentTokens().length).toBe(before + 1)
    expect(tokenNamed(NAME)).toBe(named + 1)
    expect(JSON.stringify(value)).not.toContain(token)
    expect(logged).not.toContain(token)
    // A file that was there keeps its own mode.
    if (process.platform !== 'win32') expect(fs.statSync(codexFile(home)).mode & 0o777).toBe(0o644)
  })

  it('creates the config folder and file when Codex has never run here', async () => {
    installed(true)
    const home = freshHome()
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
    expect(fs.readFileSync(codexFile(home), 'utf8')).toContain('[mcp_servers.board]')
    // A file the board makes is private to its owner: it holds a token.
    if (process.platform !== 'win32') expect(fs.statSync(codexFile(home)).mode & 0o777).toBe(0o600)
  })

  it('honours CODEX_HOME, the folder Codex reads', async () => {
    installed(true)
    const home = freshHome()
    const elsewhere = path.join(tmp, 'codex-elsewhere')
    process.env.CODEX_HOME = elsewhere
    expect(codexConfigFile(home)).toBe(path.join(elsewhere, 'config.toml'))
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).file).toBe(
      path.join(elsewhere, 'config.toml'),
    )
    expect(fs.existsSync(path.join(elsewhere, 'config.toml'))).toBe(true)
  })

  it('finds the board already connected at this address: changes nothing and mints nothing', async () => {
    installed(true)
    const home = freshHome()
    await connectMcp('codex', NAME, BOARD, new Date(), home)
    const text = fs.readFileSync(codexFile(home), 'utf8')
    const before = tokens.listAgentTokens().length
    const value = await connectMcp('codex', 'another-name', BOARD, new Date(), home)
    expect(value.status).toBe('already')
    expect(fs.readFileSync(codexFile(home), 'utf8')).toBe(text)
    expect(tokens.listAgentTokens().length).toBe(before)
  })

  it('leaves a board entry at another address alone: fails with the file and the next step, mints nothing', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    const original = '[mcp_servers.board]\nurl = "http://old.example:47100/api/mcp"\n'
    fs.writeFileSync(codexFile(home), original)
    const before = tokens.listAgentTokens().length
    const value = await connectMcp('codex', NAME, BOARD, new Date(), home)
    expect(value.status).toBe('failed')
    expect(value.reason).toContain(codexFile(home))
    expect(value.reason).toContain('Remove that entry')
    expect(fs.readFileSync(codexFile(home), 'utf8')).toBe(original)
    expect(tokens.listAgentTokens().length).toBe(before)
  })

  it('fails with the install step, and writes nothing, when Codex is not installed here', async () => {
    installed(false)
    const home = freshHome()
    const before = tokens.listAgentTokens().length
    const value = await connectMcp('codex', NAME, BOARD, new Date(), home)
    expect(value.status).toBe('failed')
    expect(value.reason).toContain('Codex is not installed on this machine')
    expect(value.reason).toContain('press Connect again')
    expect(fs.existsSync(codexFile(home))).toBe(false)
    expect(tokens.listAgentTokens().length).toBe(before)
  })

  it('reads the state without changing anything', async () => {
    installed(true)
    const home = freshHome()
    expect((await mcpStatus('codex', BOARD, home)).entry).toBe('none')
    await connectMcp('codex', NAME, BOARD, new Date(), home)
    const status = await mcpStatus('codex', BOARD, home)
    expect(status).toMatchObject({ client: 'codex', cli: 'found', entry: 'connected', file: codexFile(home) })
    expect((await mcpStatus('codex', 'http://elsewhere.example' as BoardAddress, home)).entry).toBe('other')
    installed(false)
    expect(await mcpStatus('codex', BOARD, home)).toMatchObject({
      cli: 'missing',
      reason: expect.stringContaining('not installed'),
    })
  })
})

describe('OpenCode: the board entry in its global opencode.json', () => {
  it('writes mcp.board with a minted token, keeps the rest of the document, and says where', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(opencodeFile(home)), { recursive: true })
    fs.writeFileSync(
      opencodeFile(home),
      JSON.stringify({ model: 'x/y', mcp: { other: { type: 'local', command: ['echo'] } } }, null, 2),
    )
    const before = tokens.listAgentTokens().length
    const named = tokenNamed(NAME)
    const { value, logged } = await captured(() => connectMcp('opencode', NAME, BOARD, new Date(), home))
    expect(value.status).toBe('connected')
    expect(value.file).toBe(opencodeFile(home))
    const doc = JSON.parse(fs.readFileSync(opencodeFile(home), 'utf8'))
    expect(doc.model).toBe('x/y')
    expect(doc.mcp.other).toEqual({ type: 'local', command: ['echo'] })
    expect(doc.mcp.board).toEqual({
      type: 'remote',
      url: URL,
      enabled: true,
      headers: { Authorization: expect.stringMatching(/^Bearer .+$/) },
    })
    const token = doc.mcp.board.headers.Authorization.replace(/^Bearer /, '')
    expect(tokens.listAgentTokens().length).toBe(before + 1)
    expect(tokenNamed(NAME)).toBe(named + 1)
    expect(JSON.stringify(value)).not.toContain(token)
    expect(logged).not.toContain(token)
  })

  it('honours XDG_CONFIG_HOME, where OpenCode reads its global config', async () => {
    installed(true)
    const home = freshHome()
    const xdg = path.join(tmp, 'xdg-config')
    process.env.XDG_CONFIG_HOME = xdg
    expect(opencodeConfigFile(home)).toBe(path.join(xdg, 'opencode', 'opencode.json'))
    expect((await connectMcp('opencode', NAME, BOARD, new Date(), home)).status).toBe('connected')
    expect(fs.existsSync(path.join(xdg, 'opencode', 'opencode.json'))).toBe(true)
  })

  it('finds the board already connected at this address: changes nothing and mints nothing', async () => {
    installed(true)
    const home = freshHome()
    await connectMcp('opencode', NAME, BOARD, new Date(), home)
    const text = fs.readFileSync(opencodeFile(home), 'utf8')
    const before = tokens.listAgentTokens().length
    expect((await connectMcp('opencode', 'other-name', BOARD, new Date(), home)).status).toBe('already')
    expect(fs.readFileSync(opencodeFile(home), 'utf8')).toBe(text)
    expect(tokens.listAgentTokens().length).toBe(before)
  })

  it('leaves a board entry at another address alone, and says where it is', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(opencodeFile(home)), { recursive: true })
    const original = JSON.stringify({ mcp: { board: { type: 'remote', url: 'http://old.example/api/mcp' } } })
    fs.writeFileSync(opencodeFile(home), original)
    const value = await connectMcp('opencode', NAME, BOARD, new Date(), home)
    expect(value).toMatchObject({ status: 'failed', file: opencodeFile(home) })
    expect(value.reason).toContain('Remove that entry')
    expect(fs.readFileSync(opencodeFile(home), 'utf8')).toBe(original)
  })

  it('does not rewrite a file that is not JSON, or one whose comments it would lose', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(opencodeFile(home)), { recursive: true })
    fs.writeFileSync(opencodeFile(home), '{ "model": ')
    const broken = await connectMcp('opencode', NAME, BOARD, new Date(), home)
    expect(broken.status).toBe('failed')
    expect(broken.reason).toContain('not valid JSON')
    expect(fs.readFileSync(opencodeFile(home), 'utf8')).toBe('{ "model": ')
    const commented = '// the model I use\n{ "model": "x/y" }\n'
    fs.writeFileSync(opencodeFile(home), commented)
    const withComments = await connectMcp('opencode', NAME, BOARD, new Date(), home)
    expect(withComments.status).toBe('failed')
    expect(withComments.reason).toContain('has comments')
    expect(fs.readFileSync(opencodeFile(home), 'utf8')).toBe(commented)
  })

  it('fails with the install step, and writes nothing, when OpenCode is not installed here', async () => {
    installed(false)
    const home = freshHome()
    const value = await connectMcp('opencode', NAME, BOARD, new Date(), home)
    expect(value.status).toBe('failed')
    expect(value.reason).toContain('OpenCode is not installed on this machine')
    expect(fs.existsSync(opencodeFile(home))).toBe(false)
  })

  it('reads the state without changing anything', async () => {
    installed(true)
    const home = freshHome()
    expect(await mcpStatus('opencode', BOARD, home)).toMatchObject({ cli: 'found', entry: 'none' })
    await connectMcp('opencode', NAME, BOARD, new Date(), home)
    expect(await mcpStatus('opencode', BOARD, home)).toMatchObject({ cli: 'found', entry: 'connected' })
    fs.writeFileSync(opencodeFile(home), '{ broken')
    expect(await mcpStatus('opencode', BOARD, home)).toMatchObject({
      entry: 'unknown',
      reason: expect.stringContaining('not valid JSON'),
    })
  })
})

describe('the MCP connect route, for each CLI', () => {
  const post = (body: unknown, headers: Record<string, string> = {}) =>
    guard(({ request }: { request: Request }) => api.handle(request, 'enrique'))({
      request: new Request('http://localhost/api/agent-setup/mcp/connect', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
      }),
    })

  it('connects the CLI the page sent, under the name it sent', async () => {
    installed(true)
    const named = tokenNamed('steam-engine')
    const res = await post({ client: 'opencode', name: 'steam-engine' })
    expect(res.status).toBe(200)
    const answer = await res.text()
    expect(JSON.parse(answer)).toMatchObject({ status: 'connected' })
    expect(tokenNamed('steam-engine')).toBe(named + 1)
    expect(fs.existsSync(opencodeConfigFile(HOME))).toBe(true)
  })

  it('refuses a client it does not know, and a name no agent can go by: nothing runs', async () => {
    const before = tokens.listAgentTokens().length
    expect((await post({ client: 'cursor', name: NAME })).status).toBe(400)
    expect((await post({ client: 'codex', name: 'two words' })).status).toBe(400)
    expect(tokens.listAgentTokens().length).toBe(before)
  })
})

// --- the review's findings: each has a test that failed before its fix ---

describe('the review fixes: files Connect writes', () => {
  const tableCount = (text: string) =>
    text.split('\n').filter((line) => /^\s*\[\s*mcp_servers\s*\.\s*(?:board|"board"|'board')\s*\]/.test(line))
      .length

  it('finds the board table however its header is written, and never appends a second one', async () => {
    installed(true)
    for (const header of [
      '[mcp_servers.board] # the board',
      '[ mcp_servers . "board" ]',
      "[mcp_servers.'board']",
    ]) {
      const home = freshHome()
      fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
      const live = tokens.mintAgentToken('header-check').token
      fs.writeFileSync(
        codexFile(home),
        `${header}\nurl = "${URL}"\nhttp_headers = { Authorization = "Bearer ${live}" }\n`,
      )
      const value = await connectMcp('codex', NAME, BOARD, new Date(), home)
      expect(value.status, header).toBe('already')
      expect(tableCount(fs.readFileSync(codexFile(home), 'utf8')), header).toBe(1)
    }
  })

  it('turns a board table that is off back on, in place, and keeps one table', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(
      codexFile(home),
      `model = "x"\n\n[mcp_servers.board] # off\nurl = "${URL}"\nenabled = false\nhttp_headers = { Authorization = "Bearer old-token-value" }\n\n[other]\nk = 1\n`,
    )
    expect((await mcpStatus('codex', BOARD, home)).entry).toBe('disabled')
    const value = await connectMcp('codex', NAME, BOARD, new Date(), home)
    expect(value.status).toBe('connected')
    const text = fs.readFileSync(codexFile(home), 'utf8')
    expect(tableCount(text)).toBe(1)
    expect(text).not.toContain('enabled = false')
    expect(text).not.toContain('old-token-value')
    expect(text).toContain('[other]\nk = 1')
    expect(text.startsWith('model = "x"')).toBe(true)
  })

  it('writes through a symlink to the file it points at, and keeps the link', async () => {
    installed(true)
    const home = freshHome()
    const target = path.join(home, 'dotfiles', 'opencode.json')
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, JSON.stringify({ theme: 'dark' }))
    fs.mkdirSync(path.dirname(opencodeFile(home)), { recursive: true })
    fs.symlinkSync(target, opencodeFile(home))
    expect((await connectMcp('opencode', NAME, BOARD, new Date(), home)).status).toBe('connected')
    expect(fs.lstatSync(opencodeFile(home)).isSymbolicLink()).toBe(true)
    const written = JSON.parse(fs.readFileSync(target, 'utf8'))
    expect(written.theme).toBe('dark')
    expect(written.mcp.board.url).toBe(URL)
  })

  it('reads a UTF-8 byte order mark as no comment', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(opencodeFile(home)), { recursive: true })
    fs.writeFileSync(opencodeFile(home), '\uFEFF{"theme":"x"}')
    const value = await connectMcp('opencode', NAME, BOARD, new Date(), home)
    expect(value.status).toBe('connected')
    expect(JSON.parse(fs.readFileSync(opencodeFile(home), 'utf8')).theme).toBe('x')
  })

  it('turns on an OpenCode board entry that is switched off', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(opencodeFile(home)), { recursive: true })
    fs.writeFileSync(
      opencodeFile(home),
      JSON.stringify({ mcp: { board: { type: 'remote', url: URL, enabled: false } } }),
    )
    expect((await mcpStatus('opencode', BOARD, home)).entry).toBe('disabled')
    expect((await connectMcp('opencode', NAME, BOARD, new Date(), home)).status).toBe('connected')
    expect(JSON.parse(fs.readFileSync(opencodeFile(home), 'utf8')).mcp.board.enabled).toBe(true)
  })

  it('answers the second of two presses as already connected: one entry, one token', async () => {
    installed(true)
    const home = freshHome()
    const named = tokenNamed('lone-press')
    const [first, second] = await Promise.all([
      connectMcp('codex', 'lone-press', BOARD, new Date(), home),
      connectMcp('codex', 'lone-press', BOARD, new Date(), home),
    ])
    expect([first.status, second.status].sort()).toEqual(['already', 'connected'])
    expect(tokenNamed('lone-press')).toBe(named + 1)
    expect(tableCount(fs.readFileSync(codexFile(home), 'utf8'))).toBe(1)
  })

  it('writes nothing when the file changed while the board checked the CLI', async () => {
    const touch = path.join(tmp, 'touch-during-check.mjs')
    fs.writeFileSync(
      touch,
      "import fs from 'node:fs'\nfs.appendFileSync(process.env.TOUCH_CONFIG, '# added during the check\\n')\nprocess.exit(0)\n",
    )
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(codexFile(home), 'model = "x"\n')
    process.env.TOUCH_CONFIG = codexFile(home)
    Object.assign(config, { codexBin: process.execPath, codexArgs: [touch] })
    try {
      const value = await connectMcp('codex', NAME, BOARD, new Date(), home)
      expect(value.status).toBe('failed')
      expect(value.reason).toContain('changed while the board checked Codex')
      expect(fs.readFileSync(codexFile(home), 'utf8')).toBe('model = "x"\n# added during the check\n')
    } finally {
      delete process.env.TOUCH_CONFIG
    }
  })

  it('cuts the token out of a reason in whole or in part', async () => {
    const { redactToken } = await import('./mcpConnect')
    const token = 'Abc123xyz_TokenPart0123456789'
    expect(redactToken(`header Authorization: Bearer ${token} rest`, token)).toBe(
      'header Authorization: Bearer <token> rest',
    )
    // The tail of stderr starts inside the token: the part that is there goes too.
    const cut = token.slice(9)
    expect(redactToken(`…${cut} and more`, token)).toBe('…<token> and more')
    // A short fragment is not a token: it stays.
    expect(redactToken('ok 0123', token)).toBe('ok 0123')
  })
})

describe('OpenCode multilevel delegation, turned on by the board', () => {
  it('sets experimental.subagent_depth and keeps the rest of the document', async () => {
    const home = freshHome()
    fs.mkdirSync(path.dirname(opencodeFile(home)), { recursive: true })
    fs.writeFileSync(opencodeFile(home), JSON.stringify({ model: 'x/y', experimental: { other: true } }))
    const value = await turnOnOpencodeDelegation(home)
    expect(value).toEqual({ file: opencodeFile(home), changed: true })
    const doc = JSON.parse(fs.readFileSync(opencodeFile(home), 'utf8'))
    expect(doc.experimental).toEqual({ other: true, subagent_depth: 2 })
    expect(doc.model).toBe('x/y')
    // Again: nothing to change.
    expect((await turnOnOpencodeDelegation(home)).changed).toBe(false)
  })

  it('creates the file when OpenCode has none yet', async () => {
    const home = freshHome()
    expect((await turnOnOpencodeDelegation(home)).changed).toBe(true)
    expect(JSON.parse(fs.readFileSync(opencodeFile(home), 'utf8')).experimental.subagent_depth).toBe(2)
  })

  it('does not rewrite a file with comments, and says why', async () => {
    const home = freshHome()
    fs.mkdirSync(path.dirname(opencodeFile(home)), { recursive: true })
    const commented = '// mine\n{ "model": "x/y" }\n'
    fs.writeFileSync(opencodeFile(home), commented)
    const value = await turnOnOpencodeDelegation(home)
    expect(value.changed).toBe(false)
    expect(value.reason).toContain('has comments')
    expect(fs.readFileSync(opencodeFile(home), 'utf8')).toBe(commented)
  })
})

describe('the review round 2 fixes', () => {
  it('reads a quoted "url" key in the board table as this address', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    const live = tokens.mintAgentToken('quoted-url').token
    fs.writeFileSync(
      codexFile(home),
      `[mcp_servers.board]\n"url" = "${URL}"\nhttp_headers = { Authorization = "Bearer ${live}" }\n`,
    )
    const value = await connectMcp('codex', NAME, BOARD, new Date(), home)
    expect(value.status).toBe('already')
  })

  it('writes the target of a dangling symlink, and the link stays a link', async () => {
    installed(true)
    const home = freshHome()
    const target = path.join(home, 'dotfiles', 'not-yet.json')
    fs.mkdirSync(path.dirname(opencodeFile(home)), { recursive: true })
    fs.symlinkSync(target, opencodeFile(home))
    expect((await connectMcp('opencode', NAME, BOARD, new Date(), home)).status).toBe('connected')
    expect(fs.lstatSync(opencodeFile(home)).isSymbolicLink()).toBe(true)
    expect(JSON.parse(fs.readFileSync(target, 'utf8')).mcp.board.url).toBe(URL)
  })
})

describe('the review round 3 fixes', () => {
  it('reads a quoted "enabled" key as switched off, and turns it on', async () => {
    installed(true)
    const home = freshHome()
    const live = tokens.mintAgentToken('quoted-enabled').token
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(
      codexFile(home),
      `[mcp_servers.board]\nurl = "${URL}"\n"enabled" = false\nhttp_headers = { Authorization = "Bearer ${live}" }\n`,
    )
    expect((await mcpStatus('codex', BOARD, home)).entry).toBe('disabled')
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
    const text = fs.readFileSync(codexFile(home), 'utf8')
    expect(text).not.toMatch(/enabled.*false/)
    expect(tableCountOf(text)).toBe(1)
  })

  it('replaces an entry whose token was revoked, so the server signs in again', async () => {
    installed(true)
    const home = freshHome()
    const first = await connectMcp('codex', 'revoked-entry', BOARD, new Date(), home)
    expect(first.status).toBe('connected')
    const before = fs.readFileSync(codexFile(home), 'utf8')
    const token = /Bearer ([^"]+)"/.exec(before)![1]
    const row = tokens.listAgentTokens().find((t) => t.name === 'revoked-entry')!
    tokens.revokeAgentToken(row.id)
    expect((await connectMcp('codex', 'revoked-entry', BOARD, new Date(), home)).status).toBe('connected')
    const after = fs.readFileSync(codexFile(home), 'utf8')
    expect(after).not.toContain(token)
    expect(tableCountOf(after)).toBe(1)
  })
})

const tableCountOf = (text: string) =>
  text.split('\n').filter((line) => /^\s*\[\s*mcp_servers\s*\.\s*(?:board|"board"|'board')\s*\]/.test(line))
    .length

describe('the review round 4 fixes', () => {
  it('finds a live token in the headers table of the board, and leaves the file alone', async () => {
    installed(true)
    const home = freshHome()
    const live = tokens.mintAgentToken('subtable-live').token
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    const original = `[mcp_servers.board]\nurl = "${URL}"\n\n[mcp_servers.board.http_headers]\nAuthorization = "Bearer ${live}"\n`
    fs.writeFileSync(codexFile(home), original)
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('already')
    expect(fs.readFileSync(codexFile(home), 'utf8')).toBe(original)
  })

  it('does not rewrite a headers table of the board whose token is dead, and says where', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    const original = `[mcp_servers.board]\nurl = "${URL}"\n\n[mcp_servers.board.http_headers]\nAuthorization = "Bearer dead-token-value-000000"\n`
    fs.writeFileSync(codexFile(home), original)
    const value = await connectMcp('codex', NAME, BOARD, new Date(), home)
    expect(value.status).toBe('failed')
    expect(value.reason).toContain('a table of their own')
    expect(fs.readFileSync(codexFile(home), 'utf8')).toBe(original)
  })

  it('keeps the other headers of a Codex entry when its token is replaced, and revokes the replaced token', async () => {
    installed(true)
    const home = freshHome()
    const old = tokens.mintAgentToken('replace-live').token
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(
      codexFile(home),
      `[mcp_servers.board]\nurl = "${URL}"\nenabled = false\nhttp_headers = { Authorization = "Bearer ${old}", "X-Org" = "team-7" }\n`,
    )
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
    const text = fs.readFileSync(codexFile(home), 'utf8')
    expect(text).toContain('"X-Org" = "team-7"')
    expect(text).not.toContain(old)
    expect(tokens.listAgentTokens().some((t) => t.name === 'replace-live')).toBe(false)
  })

  it('reads a quoted Authorization key as the live token it is', async () => {
    installed(true)
    const home = freshHome()
    const live = tokens.mintAgentToken('quoted-auth').token
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    const original = `[mcp_servers.board]\nurl = "${URL}"\nhttp_headers = { "Authorization" = "Bearer ${live}" }\n`
    fs.writeFileSync(codexFile(home), original)
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('already')
    expect(fs.readFileSync(codexFile(home), 'utf8')).toBe(original)
  })

  it('keeps the other keys and headers of an OpenCode board entry that is switched off', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(opencodeFile(home)), { recursive: true })
    fs.writeFileSync(
      opencodeFile(home),
      JSON.stringify({
        mcp: {
          board: { type: 'remote', url: URL, enabled: false, timeout: 60000, headers: { 'X-Org': 'acme' } },
        },
      }),
    )
    expect((await connectMcp('opencode', NAME, BOARD, new Date(), home)).status).toBe('connected')
    const board = JSON.parse(fs.readFileSync(opencodeFile(home), 'utf8')).mcp.board
    expect(board).toMatchObject({
      enabled: true,
      timeout: 60000,
      headers: { 'X-Org': 'acme', Authorization: expect.stringMatching(/^Bearer /) },
    })
  })
})

describe('the review round 5 fixes', () => {
  it('keeps an inline header with an escaped quote and a quoted key with a space exactly as written', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(
      codexFile(home),
      `[mcp_servers.board]\nurl = "${URL}"\nhttp_headers = { Authorization = "Bearer dead-token-value-000000", "X-Note" = "say \\"hi\\"", "X Org" = "acme" }\n`,
    )
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
    const text = fs.readFileSync(codexFile(home), 'utf8')
    expect(text).toContain('"X-Note" = "say \\"hi\\""')
    expect(text).toContain('"X Org" = "acme"')
    expect(text).not.toContain('dead-token-value-000000')
    expect(tableCountOf(text)).toBe(1)
  })

  it('rewrites a CRLF config whose board header has a comment, into one table', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(
      codexFile(home),
      `model = "x"\r\n[mcp_servers.board] # mine\r\nurl = "${URL}"\r\nhttp_headers = { Authorization = "Bearer dead-token-value-000000" }\r\n`,
    )
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
    const text = fs.readFileSync(codexFile(home), 'utf8')
    expect(tableCountOf(text)).toBe(1)
    expect(text).not.toContain('dead-token-value-000000')
  })
})

describe('the review round 6 shapes: refused, never rewritten', () => {
  const shapes: [string, string][] = [
    [
      'the board under [mcp_servers] as dotted keys',
      `[mcp_servers]\nboard.url = "${URL}"\nboard.http_headers = { Authorization = "Bearer live-token-value-00000000" }\n`,
    ],
    ['the board as a root inline table', `mcp_servers = { board = { url = "${URL}" } }\n`],
    ['a nested array in the board table', `[mcp_servers.board]\nargs = [\n  ["x"],\n]\nurl = "${URL}"\n`],
  ]
  for (const [what, text] of shapes) {
    it(`refuses ${what}: the file is left as it is and nothing is minted`, async () => {
      installed(true)
      const home = freshHome()
      fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
      fs.writeFileSync(codexFile(home), text)
      const before = tokens.listAgentTokens().length
      const value = await connectMcp('codex', NAME, BOARD, new Date(), home)
      expect(value.status).toBe('failed')
      expect(value.reason).toContain(codexFile(home))
      expect(fs.readFileSync(codexFile(home), 'utf8')).toBe(text)
      expect(tokens.listAgentTokens().length).toBe(before)
    })
  }

  it('still rewrites a plain board table beside another server table', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(
      codexFile(home),
      `[mcp_servers.other]\ncommand = "node"\n\n[mcp_servers.board]\nurl = "${URL}"\nhttp_headers = { Authorization = "Bearer dead-token-value-000000" }\n`,
    )
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
    const text = fs.readFileSync(codexFile(home), 'utf8')
    expect(text).toContain('[mcp_servers.other]\ncommand = "node"')
    expect(tableCountOf(text)).toBe(1)
  })
})

describe('the review round 7 fixes', () => {
  it('refuses a nested array element inside the board table, whose bracket starts a line', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    const text = `[mcp_servers.board]\nurl = "${URL}"\nargs = [\n  ["x"],\n]\nhttp_headers = { Authorization = "Bearer dead-token-value-000000" }\n`
    fs.writeFileSync(codexFile(home), text)
    const value = await connectMcp('codex', NAME, BOARD, new Date(), home)
    expect(value.status).toBe('failed')
    expect(fs.readFileSync(codexFile(home), 'utf8')).toBe(text)
  })

  it("does not refuse a project or profile named board, nor another server's env table", async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(
      codexFile(home),
      `[projects."/home/u/agent-board"]\ntrust_level = "trusted"\n\n[profiles.board]\nmodel = "x"\n\n[mcp_servers.docs]\ncommand = "npx"\n\n[mcp_servers.docs.env]\nKEY = "v"\n`,
    )
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
    const text = fs.readFileSync(codexFile(home), 'utf8')
    expect(text).toContain('[projects."/home/u/agent-board"]')
    expect(text).toContain('[mcp_servers.docs.env]\nKEY = "v"')
    expect(tableCountOf(text)).toBe(1)
  })

  it("writes an empty board table in place, as the board's own entry", async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(codexFile(home), '[mcp_servers.board]\n')
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
    expect(tableCountOf(fs.readFileSync(codexFile(home), 'utf8'))).toBe(1)
  })

  it('says a trailing comma is a trailing comma, not comments', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(opencodeFile(home)), { recursive: true })
    fs.writeFileSync(opencodeFile(home), '{ "theme": "dark", }')
    const value = await connectMcp('opencode', NAME, BOARD, new Date(), home)
    expect(value.status).toBe('failed')
    expect(value.reason).toContain('trailing comma')
    expect(value.reason).not.toContain('has comments')
  })

  it('reports a Codex entry whose token was revoked as stale, and replaces it on Connect', async () => {
    installed(true)
    const home = freshHome()
    await connectMcp('codex', 'stale-codex', BOARD, new Date(), home)
    tokens.revokeAgentToken(tokens.listAgentTokens().find((t) => t.name === 'stale-codex')!.id)
    expect((await mcpStatus('codex', BOARD, home)).entry).toBe('stale')
    expect((await connectMcp('codex', 'stale-codex', BOARD, new Date(), home)).status).toBe('connected')
    expect((await mcpStatus('codex', BOARD, home)).entry).toBe('connected')
  })

  it('removes and adds a Claude Code entry whose token no longer signs in', async () => {
    setState({ registered: URL, header: 'Bearer dead-token-value-000000' })
    const value = await connectMcp('claude', NAME, BOARD)
    expect(value.status).toBe('connected')
    const calls = runs().map((c) => c.slice(0, 2).join(' '))
    expect(calls).toContain('mcp remove')
    expect(calls).toContain('mcp add')
    expect(calls.indexOf('mcp remove')).toBeLessThan(calls.lastIndexOf('mcp add'))
  })
})

describe('the review round 8 fixes', () => {
  it('refuses a multi-line array in the board table whose element is a bracketed line with no comma', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    const text = `[mcp_servers.board]\nurl = "${URL}"\nargs = [\n  ["x"]\n]\nhttp_headers = { Authorization = "Bearer dead-token-value-000000" }\n`
    fs.writeFileSync(codexFile(home), text)
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('failed')
    expect(fs.readFileSync(codexFile(home), 'utf8')).toBe(text)
  })

  it('reads mcp_servers in a value or a quoted project name as no part of the board', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(
      codexFile(home),
      `[projects."/home/u/mcp_servers"]\ntrust_level = "trusted"\n\n[tui]\nnotes = "see the mcp_servers docs"\n\n[mcp_servers.docs]\nargs = ["/srv/mcp_servers/docs.js"]\n`,
    )
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
    expect(tableCountOf(fs.readFileSync(codexFile(home), 'utf8'))).toBe(1)
  })

  it('counts a skill download credential in the entry as no live token', async () => {
    installed(true)
    const home = freshHome()
    const skillTokens = await import('./skillTokens')
    const skill = skillTokens.mintSkillToken().token
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(
      codexFile(home),
      `[mcp_servers.board]\nurl = "${URL}"\nhttp_headers = { Authorization = "Bearer ${skill}" }\n`,
    )
    expect((await mcpStatus('codex', BOARD, home)).entry).toBe('stale')
  })

  it('keeps the header line of the board table, its comment included, when the entry is rewritten', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(
      codexFile(home),
      `[mcp_servers.board] # mine\nurl = "${URL}"\nhttp_headers = { Authorization = "Bearer dead-token-value-000000" }\n`,
    )
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
    expect(fs.readFileSync(codexFile(home), 'utf8')).toContain('[mcp_servers.board] # mine')
  })

  it('treats a Claude Code entry with no Authorization header as stale', async () => {
    setState({ registered: URL })
    expect((await mcpStatus('claude', BOARD)).entry).toBe('stale')
    expect((await connectMcp('claude', NAME, BOARD)).status).toBe('connected')
    expect(runs().map((c) => c.slice(0, 2).join(' '))).toContain('mcp remove')
  })
})

describe('the review round 9 fixes', () => {
  it('connects a valid config with a multi-line string elsewhere, and keeps the string as it was', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    const note = '[tui]\nnote = """Use the form [title\n"""\n'
    fs.writeFileSync(
      codexFile(home),
      `${note}[mcp_servers.board]\nurl = "${URL}"\nhttp_headers.Authorization = "Bearer dead-token-value-000000"\n`,
    )
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
    expect(fs.readFileSync(codexFile(home), 'utf8').startsWith(note)).toBe(true)
  })

  it('folds a dotted header key of the board table into its one http_headers table, and keeps its value', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(
      codexFile(home),
      `[mcp_servers.board]\nurl = "${URL}"\nhttp_headers.Authorization = "Bearer dead-token-value-000000"\nhttp_headers.X-Trace = "abc"\n`,
    )
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
    const text = fs.readFileSync(codexFile(home), 'utf8')
    expect(text).not.toContain('dead-token-value-000000')
    expect(text).toContain('"X-Trace" = "abc"')
    expect(text.match(/http_headers/g)?.length).toBe(1)
  })

  it('leaves a stdio board table (a command) alone, as another entry', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    const text = '[mcp_servers.board]\ncommand = "npx"\nargs = ["board-server"]\n'
    fs.writeFileSync(codexFile(home), text)
    const value = await connectMcp('codex', NAME, BOARD, new Date(), home)
    expect(value.status).toBe('failed')
    expect(fs.readFileSync(codexFile(home), 'utf8')).toBe(text)
  })

  it('refuses an array of tables or an escaped name for the board', async () => {
    installed(true)
    for (const header of ['[[mcp_servers.board]]', '[mcp_servers."bo\\u0061rd"]']) {
      const home = freshHome()
      fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
      const text = `${header}\nurl = "http://other.example/api/mcp"\n`
      fs.writeFileSync(codexFile(home), text)
      expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status, header).toBe('failed')
      expect(fs.readFileSync(codexFile(home), 'utf8'), header).toBe(text)
    }
  })

  it('reads a quoted header segment with a bracket in it as a name, not a value', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(
      codexFile(home),
      `[mcp_servers.board]\nurl = "${URL}"\nhttp_headers = { Authorization = "Bearer dead-token-value-000000" }\n\n[mcp_servers."x]y"]\ncommand = "node"\n`,
    )
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
    expect(fs.readFileSync(codexFile(home), 'utf8')).toContain('[mcp_servers."x]y"]\ncommand = "node"')
  })
})

describe('the review round 10 fixes', () => {
  it('refuses a stdio board table whose command key is quoted', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    const text = '[mcp_servers.board]\n"command" = "npx"\n'
    fs.writeFileSync(codexFile(home), text)
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('failed')
    expect(fs.readFileSync(codexFile(home), 'utf8')).toBe(text)
  })

  it('reads triple quotes inside a single-line string or a comment as no multi-line string', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(
      codexFile(home),
      `# use """ here\n[tui]\nnote = "it'''s"\n\n[mcp_servers.board]\nurl = "${URL}"\nhttp_headers = { Authorization = "Bearer dead-token-value-000000" }\n`,
    )
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
  })

  it('reads an escaped quote in a header name, and another server with an escaped backslash, as no board', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(
      codexFile(home),
      String.raw`[mcp_servers."a\\b"]` +
        '\ncommand = "node"\n\n' +
        String.raw`[projects."a\"b"]` +
        '\ntrust_level = "trusted"\n\n' +
        `[mcp_servers.board]\nurl = "${URL}"\nhttp_headers = { Authorization = "Bearer dead-token-value-000000" }\n`,
    )
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
    expect(tableCountOf(fs.readFileSync(codexFile(home), 'utf8'))).toBe(1)
  })

  it('writes the board table with the line endings the file already has', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(
      codexFile(home),
      'model = "x"\r\n[mcp_servers.board]\r\nurl = "' +
        URL +
        '"\r\nhttp_headers = { Authorization = "Bearer dead-token-value-000000" }\r\n',
    )
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
    const text = fs.readFileSync(codexFile(home), 'utf8')
    expect(
      text
        .split('\n')
        .slice(0, -1)
        .every((line) => line.endsWith('\r')),
    ).toBe(true)
  })
})

describe('the review round 11 fixes', () => {
  const plainBoard = (body = '') =>
    `${body}[mcp_servers.board]\nurl = "${URL}"\nhttp_headers = { Authorization = "Bearer dead-token-value-000000" }\n`

  it('reads a server named dashboard, or a comment with the word board, as no part of the board', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(
      codexFile(home),
      '[mcp_servers.dashboard]\ncommand = "node"\n\n[mcp_servers.other] # board notes\ncommand = "npx"\n',
    )
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
    expect(tableCountOf(fs.readFileSync(codexFile(home), 'utf8'))).toBe(1)
  })

  it('refuses a board header whose name is written with a \\U escape, when it is another address', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    const text = String.raw`[mcp_servers."\U00000062oard"]` + `\nurl = "http://other.example/api/mcp"\n`
    fs.writeFileSync(codexFile(home), text)
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('failed')
    expect(fs.readFileSync(codexFile(home), 'utf8')).toBe(text)
  })

  it('does not end a CRLF file with a lone CR when its board table is last without a newline', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(
      codexFile(home),
      'model = "x"\r\n[mcp_servers.board]\r\nurl = "' +
        URL +
        '"\r\nhttp_headers = { Authorization = "Bearer dead-token-value-000000" }',
    )
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
    const text = fs.readFileSync(codexFile(home), 'utf8')
    expect(text.endsWith('\r')).toBe(false)
    expect(tableCountOf(text)).toBe(1)
  })

  it('appends a board table to a CRLF file with CRLF lines', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(codexFile(home), 'model = "x"\r\n')
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
    const text = fs.readFileSync(codexFile(home), 'utf8')
    expect(
      text
        .split('\n')
        .slice(0, -1)
        .every((line) => line.endsWith('\r')),
    ).toBe(true)
  })

  it('reads a triple quote in a comment, or inside a single-line string, as no multi-line string', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(codexFile(home), `# x = """\n[tui]\nk = "a = '''"\n\n` + plainBoard())
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
  })

  it('refuses a multi-line string inside an array, which hides a board table from the shape check', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    const text = 'args = ["""\nx\n"""]\n\n[mcp_servers.board]\ncommand = "npx"\n'
    fs.writeFileSync(codexFile(home), text)
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('failed')
    expect(fs.readFileSync(codexFile(home), 'utf8')).toBe(text)
  })

  it("reads an escaped quote in another server's name as no board", async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(codexFile(home), String.raw`[mcp_servers."a\"b"]` + '\ncommand = "node"\n')
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
    expect(tableCountOf(fs.readFileSync(codexFile(home), 'utf8'))).toBe(1)
  })
})

describe('the review round 12 fixes', () => {
  it('appends a board table to a CRLF file with no stray CR, and the file parses as one table', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(codexFile(home), 'model = "x"\r\n\r\n[other]\r\nk = 1\r\n')
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
    const text = fs.readFileSync(codexFile(home), 'utf8')
    expect(text).not.toContain('\r\r')
    expect(tableCountOf(text)).toBe(1)
  })

  it('reads a configuration that starts with a byte order mark', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(codexFile(home), '﻿model = "x"\n')
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
  })

  it('refuses a key with no value or a bare value that is not a TOML value', async () => {
    installed(true)
    for (const body of ['model =\n', 'model = gpt 5\n']) {
      const home = freshHome()
      fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
      fs.writeFileSync(codexFile(home), body)
      expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status, body).toBe('failed')
      expect(fs.readFileSync(codexFile(home), 'utf8')).toBe(body)
    }
  })

  it('reads another server header with a trailing space, and a bare key of any length', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(
      codexFile(home),
      `[mcp_servers.other]   \ncommand = "node"\n\n[tui]\n${'k'.repeat(260)} = 1\n`,
    )
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
  })

  it('does not rewrite an OpenCode document with a number too long to keep exactly', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(opencodeFile(home)), { recursive: true })
    const text = '{"x": 12345678901234567890}'
    fs.writeFileSync(opencodeFile(home), text)
    expect((await connectMcp('opencode', NAME, BOARD, new Date(), home)).status).toBe('failed')
    expect(fs.readFileSync(opencodeFile(home), 'utf8')).toBe(text)
  })

  it('keeps an escaped Authorization key of the board table out of the other headers', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(
      codexFile(home),
      `[mcp_servers.board]\nurl = "${URL}"\nhttp_headers = { "Authorization" = "Bearer dead-token-value-000000", X = "y" }\n`,
    )
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
    const text = fs.readFileSync(codexFile(home), 'utf8')
    expect(text.match(/Authorization/g)?.length).toBe(1)
    expect(text).toContain('"X" = "y"')
  })
})

describe('the review round 13 fixes', () => {
  it('reads a long digit run inside a string as a string, not a number', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(opencodeFile(home)), { recursive: true })
    fs.writeFileSync(opencodeFile(home), '{"GUILD":"1234567890123456"}')
    expect((await connectMcp('opencode', NAME, BOARD, new Date(), home)).status).toBe('connected')
  })

  it('does not rewrite an OpenCode document with a number JSON would round, as an exponent', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(opencodeFile(home)), { recursive: true })
    const text = '{"timeout": 1e309, "keep": 1}'
    fs.writeFileSync(opencodeFile(home), text)
    expect((await connectMcp('opencode', NAME, BOARD, new Date(), home)).status).toBe('failed')
    expect(fs.readFileSync(opencodeFile(home), 'utf8')).toBe(text)
  })

  it('refuses a key or a table defined twice, which TOML does not allow', async () => {
    installed(true)
    for (const body of [
      '[mcp_servers.other]\ncommand = "a"\ncommand = "b"\n',
      '[mcp_servers.other]\ncommand = "a"\n\n[mcp_servers.other]\ncommand = "b"\n',
    ]) {
      const home = freshHome()
      fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
      fs.writeFileSync(codexFile(home), body)
      expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status, body).toBe('failed')
      expect(fs.readFileSync(codexFile(home), 'utf8')).toBe(body)
    }
  })

  it("reads another server's array of tables as another server", async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(
      codexFile(home),
      '[[mcp_servers.other.tools]]\nname = "x"\n\n[[mcp_servers.other.tools]]\nname = "y"\n',
    )
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
    expect(tableCountOf(fs.readFileSync(codexFile(home), 'utf8'))).toBe(1)
  })
})

describe('the review round 14 fixes', () => {
  it('reads a lower-case authorization header as the entry token, for Codex and OpenCode', async () => {
    installed(true)
    const live = tokens.mintAgentToken('lower-case-codex').token
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(
      codexFile(home),
      `[mcp_servers.board]\nurl = "${URL}"\nhttp_headers = { authorization = "Bearer ${live}" }\n`,
    )
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('already')
    const homeOc = freshHome()
    const liveOc = tokens.mintAgentToken('lower-case-opencode').token
    fs.mkdirSync(path.dirname(opencodeFile(homeOc)), { recursive: true })
    fs.writeFileSync(
      opencodeFile(homeOc),
      JSON.stringify({
        mcp: { board: { type: 'remote', url: URL, headers: { authorization: `Bearer ${liveOc}` } } },
      }),
    )
    expect((await connectMcp('opencode', NAME, BOARD, new Date(), homeOc)).status).toBe('already')
  })

  it('reads a sub-table repeated in each entry of an array of tables as valid', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(
      codexFile(home),
      '[[mcp_servers.other.tools]]\nname = "x"\n\n[mcp_servers.other.tools.schema]\nkind = "a"\n\n[[mcp_servers.other.tools]]\nname = "y"\n\n[mcp_servers.other.tools.schema]\nkind = "b"\n',
    )
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
  })

  it('refuses a table extended after a dotted key or an inline value defined it', async () => {
    installed(true)
    for (const body of [
      '[mcp_servers.other]\nenv.A = "1"\n\n[mcp_servers.other.env]\nB = "2"\n',
      '[mcp_servers.other]\nenv = { A = "1" }\n\n[mcp_servers.other.env.B]\nC = "2"\n',
    ]) {
      const home = freshHome()
      fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
      fs.writeFileSync(codexFile(home), body)
      expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status, body).toBe('failed')
      expect(fs.readFileSync(codexFile(home), 'utf8')).toBe(body)
    }
  })

  it('answers a CLI path that is present but cannot be run as not started, with nothing written', async () => {
    const home = freshHome()
    const dir = path.join(tmp, 'a-folder-not-a-program')
    fs.mkdirSync(dir, { recursive: true })
    Object.assign(config, { codexBin: dir, codexArgs: [] })
    const value = await connectMcp('codex', NAME, BOARD, new Date(), home)
    expect(value.status).toBe('failed')
    expect(value.reason).toContain('could not be started')
    expect(fs.existsSync(codexFile(home))).toBe(false)
  })
})

describe('the review round 15 fixes', () => {
  it('does not read an entry with two Authorization headers as signing in, and revokes every live token it carried', async () => {
    installed(true)
    const home = freshHome()
    const first = tokens.mintAgentToken('two-headers-codex').token
    const second = tokens.mintAgentToken('two-headers-codex-2').token
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(
      codexFile(home),
      `[mcp_servers.board]\nurl = "${URL}"\nhttp_headers = { Authorization = "Bearer ${first}", authorization = "Bearer ${second}" }\n`,
    )
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
    const text = fs.readFileSync(codexFile(home), 'utf8')
    expect(text).not.toContain(first)
    expect(text).not.toContain(second)
    const names = tokens.listAgentTokens().map((t) => t.name)
    expect(names).not.toContain('two-headers-codex')
    expect(names).not.toContain('two-headers-codex-2')

    const homeOc = freshHome()
    const ocFirst = tokens.mintAgentToken('two-headers-opencode').token
    const ocSecond = tokens.mintAgentToken('two-headers-opencode-2').token
    fs.mkdirSync(path.dirname(opencodeFile(homeOc)), { recursive: true })
    fs.writeFileSync(
      opencodeFile(homeOc),
      JSON.stringify({
        mcp: {
          board: {
            type: 'remote',
            url: URL,
            headers: { Authorization: `Bearer ${ocFirst}`, authorization: `Bearer ${ocSecond}` },
          },
        },
      }),
    )
    expect((await connectMcp('opencode', NAME, BOARD, new Date(), homeOc)).status).toBe('connected')
    const names2 = tokens.listAgentTokens().map((t) => t.name)
    expect(names2).not.toContain('two-headers-opencode')
    expect(names2).not.toContain('two-headers-opencode-2')
    expect(fs.readFileSync(opencodeFile(homeOc), 'utf8')).not.toContain(ocSecond)
  })

  it('refuses an array of tables over a table an earlier longer header implied, as TOML does', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    const body = '[mcp_servers.other.tools.schema]\nkind = "a"\n\n[[mcp_servers.other.tools]]\nname = "x"\n'
    fs.writeFileSync(codexFile(home), body)
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('failed')
    expect(fs.readFileSync(codexFile(home), 'utf8')).toBe(body)
  })
})

describe('the review round 16 fixes', () => {
  it('reports an OpenCode board entry at another address in opencode.jsonc, which OpenCode also reads, and writes nothing', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(opencodeFile(home)), { recursive: true })
    const jsonc = opencodeFile(home).replace(/\.json$/, '.jsonc')
    fs.writeFileSync(
      jsonc,
      '{ "mcp": { "board": { "type": "remote", "url": "http://other.example:9/api/mcp" } } }\n',
    )
    const value = await connectMcp('opencode', NAME, BOARD, new Date(), home)
    expect(value.status).toBe('failed')
    expect(value.reason).toContain('another address')
    expect(fs.existsSync(opencodeFile(home))).toBe(false)
  })

  it('reports a Claude entry at the board address in project or local scope as another one, and adds nothing', async () => {
    setState({
      registered: URL,
      header: `Bearer ${tokens.mintAgentToken('scope-live').token}`,
      scope: 'Project config (shared via .mcp.json)',
    })
    const value = await connectMcp('claude', NAME, BOARD)
    expect(value.status).toBe('failed')
    expect(runs().some((c) => c.includes('add'))).toBe(false)
  })

  it('shows a CLI that is there but cannot start as unknown, with its reason, not as missing', async () => {
    const home = freshHome()
    const dir = path.join(tmp, 'status-folder-not-a-program')
    fs.mkdirSync(dir, { recursive: true })
    Object.assign(config, { codexBin: dir, codexArgs: [] })
    const status = await mcpStatus('codex', BOARD, home)
    expect(status.cli).toBe('unknown')
    expect(status.reason).toContain('could not be started')
  })
})

describe('the review round 17 fixes', () => {
  it('shows a Claude binary that exists but cannot run as unknown, not as not installed', async () => {
    const bin = config.claudeBin
    const file = path.join(tmp, 'claude-not-executable')
    fs.writeFileSync(file, 'not a program\n', { mode: 0o644 })
    config.claudeBin = file
    try {
      const status = await mcpStatus('claude', BOARD)
      expect(status.cli).toBe('unknown')
      expect(status.reason).toContain('could not run claude')
    } finally {
      config.claudeBin = bin
    }
  })

  it('shows a CLI script whose interpreter is missing as unknown, not as not installed', async () => {
    const home = freshHome()
    const script = path.join(tmp, 'codex-script-no-interpreter')
    fs.writeFileSync(script, '#!/no/such/interpreter-for-this-test\n', { mode: 0o755 })
    Object.assign(config, { codexBin: script, codexArgs: [] })
    const status = await mcpStatus('codex', BOARD, home)
    expect(status.cli).toBe('unknown')
    expect(status.reason).not.toContain('is not installed')
  })

  it('refuses an opencode.jsonc board entry whose token no longer signs in, and changes nothing', async () => {
    installed(true)
    const home = freshHome()
    const dead = 'dead-token-for-jsonc-000000'
    fs.mkdirSync(path.dirname(opencodeFile(home)), { recursive: true })
    const jsonc = opencodeFile(home).replace(/\.json$/, '.jsonc')
    fs.writeFileSync(
      jsonc,
      JSON.stringify({
        mcp: { board: { type: 'remote', url: URL, headers: { Authorization: `Bearer ${dead}` } } },
      }),
    )
    const value = await connectMcp('opencode', NAME, BOARD, new Date(), home)
    expect(value.status).toBe('failed')
    expect(value.reason).toContain('does not sign in')
    expect(fs.existsSync(opencodeFile(home))).toBe(false)
  })
})

describe('the review round 17 Turn on wording', () => {
  it('says Turn on again, not Connect again, when the OpenCode file cannot be read for Turn on', async () => {
    const home = freshHome()
    fs.mkdirSync(path.dirname(opencodeFile(home)), { recursive: true })
    fs.writeFileSync(opencodeFile(home), '{ // a comment the board cannot keep\n "mcp": {} }\n')
    const value = await turnOnOpencodeDelegation(home)
    expect(value.changed).toBe(false)
    expect(value.reason).toContain('press Turn on again')
    expect(value.reason).not.toContain('press Connect again')
  })
})

describe('the review round 17 Turn on write failure', () => {
  it('ends a Turn on write failure with the next step', async () => {
    const home = freshHome()
    fs.mkdirSync(path.dirname(opencodeFile(home)), { recursive: true })
    fs.writeFileSync(opencodeFile(home), '{ "theme": "dark" }\n')
    const fsp = (await import('node:fs/promises')).default
    const spy = vi
      .spyOn(fsp, 'writeFile')
      .mockRejectedValueOnce(Object.assign(new Error('EACCES'), { code: 'EACCES' }))
    try {
      const value = await turnOnOpencodeDelegation(home)
      expect(value.changed).toBe(false)
      expect(value.reason).toMatch(/EACCES\. Fix it, then press Turn on again\.$/)
    } finally {
      spy.mockRestore()
    }
  })
})

describe('the review round 18 fixes', () => {
  it('reports OpenCode as not connected while opencode.jsonc refuses its board entry', async () => {
    installed(true)
    const home = freshHome()
    const live = tokens.mintAgentToken('status-jsonc-live').token
    fs.mkdirSync(path.dirname(opencodeFile(home)), { recursive: true })
    fs.writeFileSync(
      opencodeFile(home),
      JSON.stringify({
        mcp: { board: { type: 'remote', url: URL, headers: { Authorization: `Bearer ${live}` } } },
      }),
    )
    const jsonc = opencodeFile(home).replace(/\.json$/, '.jsonc')
    fs.writeFileSync(
      jsonc,
      JSON.stringify({
        mcp: {
          board: { type: 'remote', url: URL, enabled: false, headers: { Authorization: `Bearer ${live}` } },
        },
      }),
    )
    const status = await mcpStatus('opencode', BOARD, home)
    expect(status.entry).not.toBe('connected')
    expect(status.reason).toContain('switched off')
  })

  it('reports a bare CLI name found on PATH, to a script whose interpreter is missing, as unknown', async () => {
    const home = freshHome()
    const dir = path.join(tmp, 'path-bin-round-18')
    fs.mkdirSync(dir, { recursive: true })
    const script = path.join(dir, 'frh-codex-bare-round-18')
    fs.writeFileSync(script, '#!/no/such/interpreter-round-18\n', { mode: 0o755 })
    const savedPath = process.env.PATH
    process.env.PATH = `${dir}${path.delimiter}${savedPath ?? ''}`
    Object.assign(config, { codexBin: 'frh-codex-bare-round-18', codexArgs: [] })
    try {
      const status = await mcpStatus('codex', BOARD, home)
      expect(status.cli).toBe('unknown')
      expect(status.reason).not.toContain('is not installed')
    } finally {
      process.env.PATH = savedPath
    }
  })

  it('answers already, and writes nothing, for a live opencode.jsonc entry at this address with no opencode.json', async () => {
    installed(true)
    const home = freshHome()
    const live = tokens.mintAgentToken('jsonc-already-live').token
    fs.mkdirSync(path.dirname(opencodeFile(home)), { recursive: true })
    const jsonc = opencodeFile(home).replace(/\.json$/, '.jsonc')
    fs.writeFileSync(
      jsonc,
      JSON.stringify({
        mcp: { board: { type: 'remote', url: URL, headers: { Authorization: `Bearer ${live}` } } },
      }),
    )
    const before = tokens.listAgentTokens().length
    const value = await connectMcp('opencode', NAME, BOARD, new Date(), home)
    expect(value.status).toBe('already')
    expect(value.file).toBe(jsonc)
    expect(fs.existsSync(opencodeFile(home))).toBe(false)
    expect(tokens.listAgentTokens().length).toBe(before)
  })
})

describe('the review round 19 fix', () => {
  it('reports OpenCode connected from a live opencode.jsonc entry at this address, as Connect answers already', async () => {
    installed(true)
    const home = freshHome()
    const live = tokens.mintAgentToken('status-jsonc-only').token
    fs.mkdirSync(path.dirname(opencodeFile(home)), { recursive: true })
    const jsonc = opencodeFile(home).replace(/\.json$/, '.jsonc')
    fs.writeFileSync(
      jsonc,
      JSON.stringify({
        mcp: { board: { type: 'remote', url: URL, headers: { Authorization: `Bearer ${live}` } } },
      }),
    )
    const status = await mcpStatus('opencode', BOARD, home)
    expect(status.entry).toBe('connected')
    expect(status.file).toBe(jsonc)
    expect((await connectMcp('opencode', NAME, BOARD, new Date(), home)).status).toBe('already')
  })
})

describe('the review round 20 fixes', () => {
  it('does not read a jsonc board entry with two Authorization headers as signed in', async () => {
    installed(true)
    const home = freshHome()
    const live = tokens.mintAgentToken('jsonc-two-headers-live').token
    const dead = 'dead-second-header-000000'
    fs.mkdirSync(path.dirname(opencodeFile(home)), { recursive: true })
    const jsonc = opencodeFile(home).replace(/\.json$/, '.jsonc')
    fs.writeFileSync(
      jsonc,
      JSON.stringify({
        mcp: {
          board: {
            type: 'remote',
            url: URL,
            headers: { Authorization: `Bearer ${live}`, authorization: `Bearer ${dead}` },
          },
        },
      }),
    )
    expect((await mcpStatus('opencode', BOARD, home)).entry).not.toBe('connected')
    expect((await connectMcp('opencode', NAME, BOARD, new Date(), home)).status).toBe('failed')
  })

  it('does not read a jsonc board entry without a remote type as signed in', async () => {
    installed(true)
    const home = freshHome()
    const live = tokens.mintAgentToken('jsonc-no-type-live').token
    fs.mkdirSync(path.dirname(opencodeFile(home)), { recursive: true })
    const jsonc = opencodeFile(home).replace(/\.json$/, '.jsonc')
    fs.writeFileSync(
      jsonc,
      JSON.stringify({ mcp: { board: { url: URL, headers: { Authorization: `Bearer ${live}` } } } }),
    )
    expect((await mcpStatus('opencode', BOARD, home)).entry).not.toBe('connected')
    expect((await connectMcp('opencode', NAME, BOARD, new Date(), home)).status).toBe('failed')
  })

  it('gives the status of an OpenCode entry at another address the file, as Connect does', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(opencodeFile(home)), { recursive: true })
    fs.writeFileSync(
      opencodeFile(home),
      JSON.stringify({ mcp: { board: { type: 'remote', url: 'http://other.example:9/api/mcp' } } }),
    )
    const status = await mcpStatus('opencode', BOARD, home)
    expect(status.entry).toBe('other')
    expect(status.reason).toContain(opencodeFile(home))
    expect((await connectMcp('opencode', NAME, BOARD, new Date(), home)).reason).toContain(opencodeFile(home))
  })
})

describe('the review round 21 fixes', () => {
  it("says an OpenCode entry at this address without type remote is the board's, and what to do", async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(opencodeFile(home)), { recursive: true })
    fs.writeFileSync(
      opencodeFile(home),
      JSON.stringify({ mcp: { board: { url: URL, headers: { Authorization: 'Bearer untyped-000000' } } } }),
    )
    const status = await mcpStatus('opencode', BOARD, home)
    expect(status.reason).toContain('"type": "remote"')
    expect(status.reason).not.toContain('another address')
    const value = await connectMcp('opencode', NAME, BOARD, new Date(), home)
    expect(value.status).toBe('failed')
    expect(value.reason).toContain('"type": "remote"')
  })

  it('refuses an opencode.json whose mcp is not an object, and does not replace it', async () => {
    installed(true)
    const home = freshHome()
    const body = '{ "mcp": "not an object" }\n'
    fs.mkdirSync(path.dirname(opencodeFile(home)), { recursive: true })
    fs.writeFileSync(opencodeFile(home), body)
    const value = await connectMcp('opencode', NAME, BOARD, new Date(), home)
    expect(value.status).toBe('failed')
    expect(value.reason).toContain('not an object')
    expect(fs.readFileSync(opencodeFile(home), 'utf8')).toBe(body)
  })
})

describe('the review round 22 fixes', () => {
  it('gives the status of an opencode.json whose mcp is not an object the reason Connect gives', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(opencodeFile(home)), { recursive: true })
    fs.writeFileSync(opencodeFile(home), '{ "mcp": "not an object" }\n')
    const status = await mcpStatus('opencode', BOARD, home)
    expect(status.entry).toBe('unknown')
    expect(status.reason).toContain('not an object')
    expect((await connectMcp('opencode', NAME, BOARD, new Date(), home)).reason).toContain('not an object')
  })

  it('reads a live opencode.jsonc entry as in use even when opencode.json has no type, for Connect and the status alike', async () => {
    installed(true)
    const home = freshHome()
    const live = tokens.mintAgentToken('untyped-json-jsonc-live').token
    fs.mkdirSync(path.dirname(opencodeFile(home)), { recursive: true })
    fs.writeFileSync(
      opencodeFile(home),
      JSON.stringify({
        mcp: { board: { url: URL, headers: { Authorization: 'Bearer untyped-json-000000' } } },
      }),
    )
    const jsonc = opencodeFile(home).replace(/\.json$/, '.jsonc')
    fs.writeFileSync(
      jsonc,
      JSON.stringify({
        mcp: { board: { type: 'remote', url: URL, headers: { Authorization: `Bearer ${live}` } } },
      }),
    )
    const status = await mcpStatus('opencode', BOARD, home)
    expect(status.entry).toBe('connected')
    expect(status.file).toBe(jsonc)
    expect((await connectMcp('opencode', NAME, BOARD, new Date(), home)).status).toBe('already')
  })
})

describe('the review round 23 fixes', () => {
  it('refuses an opencode.json whose board entry under mcp is not an object, and does not replace it', async () => {
    installed(true)
    const home = freshHome()
    const body = '{ "mcp": { "board": "my notes" } }\n'
    fs.mkdirSync(path.dirname(opencodeFile(home)), { recursive: true })
    fs.writeFileSync(opencodeFile(home), body)
    const value = await connectMcp('opencode', NAME, BOARD, new Date(), home)
    expect(value.status).toBe('failed')
    expect(value.reason).toContain('not an object')
    expect(fs.readFileSync(opencodeFile(home), 'utf8')).toBe(body)
    expect((await mcpStatus('opencode', BOARD, home)).entry).toBe('unknown')
  })

  it('does not read a commented-out Codex Authorization line as a header that signs in', async () => {
    installed(true)
    const home = freshHome()
    const live = tokens.mintAgentToken('commented-codex-auth').token
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(
      codexFile(home),
      `[mcp_servers.board]\nurl = "${URL}"\n# Authorization = "Bearer ${live}"\n`,
    )
    expect((await mcpStatus('codex', BOARD, home)).entry).not.toBe('connected')
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
    // The comment stays as the person wrote it; the header the board sends is the new one, not the commented token.
    const live_lines = fs
      .readFileSync(codexFile(home), 'utf8')
      .split('\n')
      .filter((line) => !/^\s*#/.test(line))
      .join('\n')
    expect(live_lines).not.toContain(live)
    expect(live_lines).toContain('http_headers')
  })

  it('refuses an opencode.jsonc that is not valid JSON, since OpenCode reads it, and writes nothing', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(opencodeFile(home)), { recursive: true })
    const jsonc = opencodeFile(home).replace(/\.json$/, '.jsonc')
    fs.writeFileSync(jsonc, '{ "mcp": { "board": ')
    const value = await connectMcp('opencode', NAME, BOARD, new Date(), home)
    expect(value.status).toBe('failed')
    expect(value.reason).toContain('not valid JSON')
    expect(fs.existsSync(opencodeFile(home))).toBe(false)
  })
})

describe('the review round 24 fix', () => {
  it('does not read an Authorization that follows a trailing comment on a Codex line as a header', async () => {
    installed(true)
    const home = freshHome()
    const live = tokens.mintAgentToken('trailing-comment-codex').token
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(
      codexFile(home),
      `[mcp_servers.board]\nurl = "${URL}" # Authorization = "Bearer ${live}"\n`,
    )
    expect((await mcpStatus('codex', BOARD, home)).entry).not.toBe('connected')
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
  })
})

describe('the review round 25 fixes: Codex is read as TOML', () => {
  it('reads an escaped Authorization key as the header it is, and an entry with it as signed in', async () => {
    installed(true)
    const home = freshHome()
    const live = tokens.mintAgentToken('escaped-key-live').token
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(
      codexFile(home),
      `[mcp_servers.board]\nurl = "${URL}"\nhttp_headers = { "Author\\u0069zation" = "Bearer ${live}" }\n`,
    )
    expect((await mcpStatus('codex', BOARD, home)).entry).toBe('connected')
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('already')
  })

  it('does not read a top-level Authorization key of the board table as its header', async () => {
    installed(true)
    const home = freshHome()
    const live = tokens.mintAgentToken('top-level-key-live').token
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(
      codexFile(home),
      `[mcp_servers.board]\nurl = "${URL}"\nAuthorization = "Bearer ${live}"\n`,
    )
    expect((await mcpStatus('codex', BOARD, home)).entry).not.toBe('connected')
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
  })

  it('does not read Authorization text inside a string value as a header', async () => {
    installed(true)
    const home = freshHome()
    const live = tokens.mintAgentToken('string-value-live').token
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(
      codexFile(home),
      `[mcp_servers.board]\nurl = "${URL}"\nnote = "Authorization = \\"Bearer ${live}\\""\n`,
    )
    expect((await mcpStatus('codex', BOARD, home)).entry).not.toBe('connected')
  })

  it('reads the live header of a board table whose other string has the same text, as connected', async () => {
    installed(true)
    const home = freshHome()
    const live = tokens.mintAgentToken('beside-string-live').token
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(
      codexFile(home),
      `[mcp_servers.board]\nurl = "${URL}"\nnote = "Authorization = \\"Bearer dead-000000\\""\nhttp_headers = { Authorization = "Bearer ${live}" }\n`,
    )
    expect((await mcpStatus('codex', BOARD, home)).entry).toBe('connected')
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('already')
  })

  it('refuses a config that is not valid TOML (a leading-zero integer), and does not write it', async () => {
    installed(true)
    const home = freshHome()
    const body = 'count = 01\n\n[mcp_servers.board]\nurl = "http://other.example/api/mcp"\n'
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(codexFile(home), body)
    const value = await connectMcp('codex', NAME, BOARD, new Date(), home)
    expect(value.status).toBe('failed')
    expect(value.reason).toContain('not valid TOML')
    expect(fs.readFileSync(codexFile(home), 'utf8')).toBe(body)
  })
})

describe('the review round 26 fixes', () => {
  it('reads a valid Codex config with an integer past 2^53, and writes it back with the integer', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(codexFile(home), 'big = 9007199254740993\n')
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
    expect(fs.readFileSync(codexFile(home), 'utf8')).toContain('big = 9007199254740993')
  })

  it('replaces a stale Codex token written under an escaped Authorization key', async () => {
    installed(true)
    const home = freshHome()
    const dead = tokens.mintAgentToken('escaped-stale').token
    tokens.revokeAgentToken(tokens.listAgentTokens().find((t) => t.name === 'escaped-stale')!.id)
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(
      codexFile(home),
      `[mcp_servers.board]\nurl = "${URL}"\nhttp_headers = { "Auth\\u006frization" = "Bearer ${dead}" }\n`,
    )
    expect((await mcpStatus('codex', BOARD, home)).entry).toBe('stale')
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
    expect(fs.readFileSync(codexFile(home), 'utf8')).not.toContain(dead)
  })

  it('tells a disabled Codex entry with a live token in its headers table to switch on, and revokes the token it made', async () => {
    installed(true)
    const home = freshHome()
    const live = tokens.mintAgentToken('disabled-headers-live').token
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(
      codexFile(home),
      `[mcp_servers.board]\nurl = "${URL}"\nenabled = false\n\n[mcp_servers.board.http_headers]\nAuthorization = "Bearer ${live}"\n`,
    )
    const before = tokens.listAgentTokens().length
    const value = await connectMcp('codex', NAME, BOARD, new Date(), home)
    expect(value.status).toBe('failed')
    expect(value.reason).toContain('set enabled = true')
    expect(tokens.listAgentTokens().length).toBe(before)
  })

  it('says an OpenCode local server under the board name is a local server, not an entry at another address', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(opencodeFile(home)), { recursive: true })
    const body = JSON.stringify({ mcp: { board: { type: 'local', command: ['npx', 'board-server'] } } })
    fs.writeFileSync(opencodeFile(home), body)
    const value = await connectMcp('opencode', NAME, BOARD, new Date(), home)
    expect(value.status).toBe('failed')
    expect(value.reason).toContain('local server')
    expect(value.reason).not.toContain('another address')
    expect(fs.readFileSync(opencodeFile(home), 'utf8')).toBe(body)
  })
})

describe('the review round 27 fixes', () => {
  it('replaces a stale Codex token written under a \\U-escaped Authorization key', async () => {
    installed(true)
    const home = freshHome()
    const dead = tokens.mintAgentToken('upper-escape-stale').token
    tokens.revokeAgentToken(tokens.listAgentTokens().find((t) => t.name === 'upper-escape-stale')!.id)
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(
      codexFile(home),
      `[mcp_servers.board]\nurl = "${URL}"\nhttp_headers = { "\\U00000041uthorization" = "Bearer ${dead}" }\n`,
    )
    expect((await mcpStatus('codex', BOARD, home)).entry).toBe('stale')
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
    expect(fs.readFileSync(codexFile(home), 'utf8')).not.toContain(dead)
  })

  it('says an OpenCode local server under the board name in opencode.jsonc is a local server', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(opencodeFile(home)), { recursive: true })
    const jsonc = opencodeFile(home).replace(/\.json$/, '.jsonc')
    fs.writeFileSync(jsonc, JSON.stringify({ mcp: { board: { type: 'local', command: ['npx', 'x'] } } }))
    const value = await connectMcp('opencode', NAME, BOARD, new Date(), home)
    expect(value.status).toBe('failed')
    expect(value.reason).toContain('local server')
    expect(value.reason).not.toContain('another address')
  })

  it('gives the status of a switched-off Codex entry with a live headers table the hand edit, as Connect does', async () => {
    installed(true)
    const home = freshHome()
    const live = tokens.mintAgentToken('status-disabled-headers').token
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(
      codexFile(home),
      `[mcp_servers.board]\nurl = "${URL}"\nenabled = false\n\n[mcp_servers.board.http_headers]\nAuthorization = "Bearer ${live}"\n`,
    )
    const status = await mcpStatus('codex', BOARD, home)
    expect(status.entry).toBe('unknown')
    expect(status.reason).toContain('set enabled = true')
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).reason).toContain('set enabled = true')
  })

  it('names the hand edit for a quoted board and headers table too, as Connect does', async () => {
    installed(true)
    const home = freshHome()
    const live = tokens.mintAgentToken('quoted-headers-disabled').token
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(
      codexFile(home),
      `[mcp_servers.board]\nurl = "${URL}"\nenabled = false\n\n[mcp_servers.'board'.http_headers]\nAuthorization = "Bearer ${live}"\n`,
    )
    const value = await connectMcp('codex', NAME, BOARD, new Date(), home)
    expect(value.status).toBe('failed')
    expect(value.reason).toContain('set enabled = true')
  })
})

describe('the review round 28 fixes', () => {
  it('recognises a quoted "mcp_servers" spelling of the headers table, for status and Connect alike', async () => {
    installed(true)
    const home = freshHome()
    const dead = tokens.mintAgentToken('quoted-mcp-servers-dead').token
    tokens.revokeAgentToken(tokens.listAgentTokens().find((t) => t.name === 'quoted-mcp-servers-dead')!.id)
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(
      codexFile(home),
      `["mcp_servers".board]\nurl = "${URL}"\n\n["mcp_servers".board.http_headers]\nAuthorization = "Bearer ${dead}"\n`,
    )
    expect((await mcpStatus('codex', BOARD, home)).reason).toContain('a table of their own')
    const value = await connectMcp('codex', NAME, BOARD, new Date(), home)
    expect(value.status).toBe('failed')
    expect(value.reason).toContain('a table of their own')
  })

  it('refuses mcp_servers written inline, and does not write a board table beside it', async () => {
    installed(true)
    const home = freshHome()
    const body = 'mcp_servers = { github = { command = "npx" } }\n'
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(codexFile(home), body)
    const value = await connectMcp('codex', NAME, BOARD, new Date(), home)
    expect(value.status).toBe('failed')
    expect(value.reason).toContain('written as keys')
    expect(fs.readFileSync(codexFile(home), 'utf8')).toBe(body)
  })

  it('gives a headers table with a non-string value the same answer from status and Connect, and mints nothing', async () => {
    installed(true)
    const home = freshHome()
    const dead = tokens.mintAgentToken('datetime-headers-dead').token
    tokens.revokeAgentToken(tokens.listAgentTokens().find((t) => t.name === 'datetime-headers-dead')!.id)
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(
      codexFile(home),
      `[mcp_servers.board]\nurl = "${URL}"\n\n[mcp_servers.board.http_headers]\nAuthorization = "Bearer ${dead}"\nWhen = 1979-05-27\n`,
    )
    const status = await mcpStatus('codex', BOARD, home)
    const before = tokens.listAgentTokens().length
    const value = await connectMcp('codex', NAME, BOARD, new Date(), home)
    expect(status.reason).toContain('a table of their own')
    expect(value.reason).toBe(status.reason)
    expect(tokens.listAgentTokens().length).toBe(before)
  })

  it('says a stale board entry written inline under [mcp_servers] is refused, in the status too', async () => {
    installed(true)
    const home = freshHome()
    const dead = tokens.mintAgentToken('inline-board-dead').token
    tokens.revokeAgentToken(tokens.listAgentTokens().find((t) => t.name === 'inline-board-dead')!.id)
    const body = `[mcp_servers]\nboard = { url = "${URL}", http_headers = { Authorization = "Bearer ${dead}" } }\n`
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(codexFile(home), body)
    const status = await mcpStatus('codex', BOARD, home)
    expect(status.reason).toBeTruthy()
    const value = await connectMcp('codex', NAME, BOARD, new Date(), home)
    expect(value.status).toBe('failed')
    expect(fs.readFileSync(codexFile(home), 'utf8')).toBe(body)
  })
})

describe('the review round 29 fix', () => {
  it('rewrites a board table whose mcp_servers segment is quoted, in place, with the new token', async () => {
    installed(true)
    const home = freshHome()
    const dead = tokens.mintAgentToken('quoted-segment-dead').token
    tokens.revokeAgentToken(tokens.listAgentTokens().find((t) => t.name === 'quoted-segment-dead')!.id)
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(
      codexFile(home),
      `["mcp_servers".board]\nurl = "${URL}"\nhttp_headers = { Authorization = "Bearer ${dead}" }\n`,
    )
    expect((await mcpStatus('codex', BOARD, home)).entry).toBe('stale')
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
    const text = fs.readFileSync(codexFile(home), 'utf8')
    expect(text.startsWith('["mcp_servers".board]\n')).toBe(true)
    expect(text).not.toContain(dead)
    expect(text.match(/\[/g)?.length).toBe(1)
  })

  it('gives the status of a board table with no url the refusal Connect gives, and nothing for a board it can write', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(codexFile(home), '["mcp_servers".board]\nenabled = true\n')
    expect((await mcpStatus('codex', BOARD, home)).entry).toBe('none')
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
  })
})

describe('the review round 30 fix', () => {
  it('rewrites a board table with a nested array as one table: the entry is switched on, and the array is kept', async () => {
    installed(true)
    const home = freshHome()
    const dead = tokens.mintAgentToken('nested-array-dead').token
    tokens.revokeAgentToken(tokens.listAgentTokens().find((t) => t.name === 'nested-array-dead')!.id)
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(
      codexFile(home),
      `[mcp_servers.board]\nurl = "${URL}"\nhttp_headers = { Authorization = "Bearer ${dead}" }\nargs_list = [\n  ["x"],\n]\nenabled = false\n`,
    )
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
    const text = fs.readFileSync(codexFile(home), 'utf8')
    expect(text).toContain('args_list = [\n  ["x"],\n]')
    expect(text).not.toContain('enabled = false')
  })

  it('does not read a header-looking line inside a multi-line string as a table', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    const note = 'note = """\n[mcp_servers.other]\ncommand = "x"\n"""\n'
    fs.writeFileSync(
      codexFile(home),
      `[mcp_servers.board]\nurl = "${URL}"\nhttp_headers = { Authorization = "Bearer dead-token-value-000000" }\n${note}enabled = false\n`,
    )
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
    const text = fs.readFileSync(codexFile(home), 'utf8')
    expect(text).toContain(note)
    expect(text).not.toContain('enabled = false')
  })
})

describe('the review round 32 fixes: TOML text is read by its place, not by its characters', () => {
  const dead = 'dead-token-value-000000'
  const writeCodex = (home: string, body: string) => {
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(codexFile(home), body)
  }

  it('keeps a multi-line string in the board table whose line reads like a board key', async () => {
    installed(true)
    const home = freshHome()
    writeCodex(
      home,
      `[mcp_servers.board]\nurl = "${URL}"\nhttp_headers = { Authorization = "Bearer ${dead}" }\nnote = """\nurl = "keep"\n"""\n`,
    )
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
    expect(fs.readFileSync(codexFile(home), 'utf8')).toContain('url = "keep"')
  })

  it('reads a four-quote run as a closing run with one quote of text, so the board table after it is seen', async () => {
    installed(true)
    const home = freshHome()
    writeCodex(
      home,
      `x = ["""a""""]\n\n[mcp_servers.board]\nurl = "${URL}"\nhttp_headers = { Authorization = "Bearer ${dead}" }\nenabled = false\n`,
    )
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
  })

  it('does not close a multi-line string at an escaped triple quote', async () => {
    installed(true)
    const home = freshHome()
    writeCodex(
      home,
      `note = """x\\"""y\n"""\n[mcp_servers.board]\nurl = "${URL}"\nhttp_headers = { Authorization = "Bearer ${dead}" }\n`,
    )
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
  })

  it('does not refuse a board whose string holds a headers-table line', async () => {
    installed(true)
    const home = freshHome()
    writeCodex(
      home,
      `[mcp_servers.board]\nurl = "${URL}"\nhttp_headers = { Authorization = "Bearer ${dead}" }\nnote = """\n[mcp_servers.board.http_headers]\n"""\n`,
    )
    const value = await connectMcp('codex', NAME, BOARD, new Date(), home)
    expect(value.reason ?? '').not.toContain('a table of their own')
    expect(value.status).toBe('connected')
  })

  it('finds the board table under an escaped name, and rewrites it in place', async () => {
    installed(true)
    const home = freshHome()
    writeCodex(
      home,
      `[mcp_servers."\\u0062oard"]\nurl = "${URL}"\nhttp_headers = { Authorization = "Bearer ${dead}" }\n`,
    )
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
    expect(fs.readFileSync(codexFile(home), 'utf8').match(/mcp_servers/g)?.length).toBe(1)
  })

  it('does not read an array element that names mcp_servers as keys at the top', async () => {
    installed(true)
    const home = freshHome()
    writeCodex(
      home,
      `[profiles.x]\nlist = [\n  "mcp_servers.board",\n]\n\n[mcp_servers.board]\nurl = "${URL}"\nhttp_headers = { Authorization = "Bearer ${dead}" }\n`,
    )
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
  })

  it('names the stdio key that is there, not "a command" when it is only env', async () => {
    installed(true)
    const home = freshHome()
    writeCodex(home, `[mcp_servers.board]\nurl = "${URL}"\nenv = { A = "1" }\n`)
    const value = await connectMcp('codex', NAME, BOARD, new Date(), home)
    expect(value.reason).toContain('env setting')
    expect(value.reason).not.toContain('a command')
  })
})

describe('the review round 33 fixes', () => {
  it('does not refuse a mcp_servers key of another table, as if it were a root key', async () => {
    installed(true)
    const home = freshHome()
    const dead = 'dead-token-value-000000'
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(
      codexFile(home),
      `[features]\nmcp_servers = true\n\n[mcp_servers.board]\nurl = "${URL}"\nhttp_headers = { Authorization = "Bearer ${dead}" }\n`,
    )
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
  })

  it('keeps and replaces a board table whose url key is written with an escape', async () => {
    installed(true)
    const home = freshHome()
    const dead = 'dead-token-value-000000'
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(
      codexFile(home),
      `[mcp_servers.board]\n"\\u0075rl" = "${URL}"\nhttp_headers = { Authorization = "Bearer ${dead}" }\n`,
    )
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
    const text = fs.readFileSync(codexFile(home), 'utf8')
    expect(text).not.toContain('u0075rl')
    expect(text.match(/url/g)?.length).toBe(1)
    expect(text).not.toContain(dead)
  })
})

describe('the review round 34 fixes', () => {
  const dead = 'dead-token-value-000000'

  it('does not read a quoted root key with a dot as the mcp_servers key', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(
      codexFile(home),
      `"mcp_servers.x" = 1\n\n[mcp_servers.board]\nurl = "${URL}"\nhttp_headers = { Authorization = "Bearer ${dead}" }\n`,
    )
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
  })

  it('replaces a board entry whose url is a multi-line string', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(
      codexFile(home),
      `[mcp_servers.board]\nurl = """\n${URL}"""\nhttp_headers = { Authorization = "Bearer ${dead}" }\n`,
    )
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
    const text = fs.readFileSync(codexFile(home), 'utf8')
    expect(text).not.toContain(dead)
    expect(text.match(/url/g)?.length).toBe(1)
  })

  it('replaces the token of an http_headers inline table spread over several lines', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(
      codexFile(home),
      `[mcp_servers.board]\nurl = "${URL}"\nhttp_headers = {\n  Authorization = "Bearer ${dead}",\n  "X-Trace" = "abc",\n}\nenv_http_headers = { A = "b" }\n`,
    )
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
    const text = fs.readFileSync(codexFile(home), 'utf8')
    expect(text).not.toContain(dead)
    expect(text).toContain('"X-Trace" = "abc"')
    expect(text).toContain('env_http_headers = { A = "b" }')
  })

  it('does not call a live Codex entry connected while the CLI is not installed', async () => {
    installed(false)
    const home = freshHome()
    const live = tokens.mintAgentToken('missing-cli-live').token
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(
      codexFile(home),
      `[mcp_servers.board]\nurl = "${URL}"\nhttp_headers = { Authorization = "Bearer ${live}" }\n`,
    )
    const value = await connectMcp('codex', NAME, BOARD, new Date(), home)
    expect(value.status).toBe('failed')
    expect(value.reason).toContain('not installed')
  })
})

describe('the review round 35 fix', () => {
  it('replaces the token of a board value whose first line has an escaped key and runs over several lines', async () => {
    installed(true)
    const home = freshHome()
    const dead = 'dead-token-value-000000'
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(
      codexFile(home),
      `[mcp_servers.board]\n"\\u0075rl" = """\n${URL}"""\n"\\u0068ttp_headers" = {\n  Authorization = "Bearer ${dead}",\n}\n`,
    )
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
    const text = fs.readFileSync(codexFile(home), 'utf8')
    expect(text).not.toContain(dead)
    expect(text.match(/url/g)?.length).toBe(1)
  })
})

describe('the review round 36 fix', () => {
  it('keeps a quoted key segment that holds an equals sign whole, so the board table is still rewritten', async () => {
    installed(true)
    const home = freshHome()
    const dead = 'dead-token-value-000000'
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(
      codexFile(home),
      `[mcp_servers.board]\nurl = "${URL}"\n"http_headers"."X=Y" = """\nv"""\n"http_headers".Authorization = "Bearer ${dead}"\n`,
    )
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('connected')
    expect(fs.readFileSync(codexFile(home), 'utf8')).not.toContain(dead)
  })
})

describe('the review round 37 fixes', () => {
  it('refuses an escaped mcp_servers root key as written as keys, and does not rewrite it', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    const body = '"mcp_servers".other.url = "https://o.example/mcp"\nmodel = "x"\n'
    fs.writeFileSync(codexFile(home), body)
    const value = await connectMcp('codex', NAME, BOARD, new Date(), home)
    expect(value.status).toBe('failed')
    expect(value.reason).toContain('written as keys')
    expect(fs.readFileSync(codexFile(home), 'utf8')).toBe(body)
  })

  it('gives a scalar root mcp_servers its own reason, not the written-as-keys one', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(codexFile(home), 'mcp_servers = 3\n')
    const value = await connectMcp('codex', NAME, BOARD, new Date(), home)
    expect(value.status).toBe('failed')
    expect(value.reason).toContain('not a table')
    expect(value.reason).not.toContain('written as keys')
  })

  it('reads an exponent number in opencode.json that is exact, and connects', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(opencodeFile(home)), { recursive: true })
    fs.writeFileSync(opencodeFile(home), '{"x":1e3,"y":2.5e1,"mcp":{}}\n')
    expect((await connectMcp('opencode', NAME, BOARD, new Date(), home)).status).toBe('connected')
  })
})

describe('the review round 38 fixes', () => {
  it('reads a lowercase bearer scheme as the live token it is, and replaces the old token on Connect', async () => {
    installed(true)
    const home = freshHome()
    const live = tokens.mintAgentToken('lowercase-bearer-live').token
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(
      codexFile(home),
      `[mcp_servers.board]\nurl = "${URL}"\nhttp_headers = { Authorization = "bearer ${live}" }\n`,
    )
    expect((await mcpStatus('codex', BOARD, home)).entry).toBe('connected')
    expect((await connectMcp('codex', NAME, BOARD, new Date(), home)).status).toBe('already')
  })

  it('accepts a decimal with trailing zeros as exact, and connects', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(opencodeFile(home)), { recursive: true })
    fs.writeFileSync(opencodeFile(home), '{"timeout":0.1000000000000000,"mcp":{}}\n')
    expect((await connectMcp('opencode', NAME, BOARD, new Date(), home)).status).toBe('connected')
  })

  it('gives an unspaced scalar root mcp_servers the not-a-table reason', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(codexFile(home), 'mcp_servers=3.5\n')
    const value = await connectMcp('codex', NAME, BOARD, new Date(), home)
    expect(value.reason).toContain('not a table')
    expect(value.reason).not.toContain('written as keys')
  })

  it('gives a long number that is only in a comment the comments reason, not the too-long one', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(opencodeFile(home)), { recursive: true })
    fs.writeFileSync(opencodeFile(home), '// v 1e400\n{"x":1,"mcp":{}}\n')
    const value = await connectMcp('opencode', NAME, BOARD, new Date(), home)
    expect(value.status).toBe('failed')
    expect(value.reason).toContain('comments')
    expect(value.reason).not.toContain('too long')
  })
})

describe('the review round 38 number rule', () => {
  it('does not call the digits of a long string a number, and connects', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(opencodeFile(home)), { recursive: true })
    fs.writeFileSync(opencodeFile(home), '{"id":"12345678901234567890123","mcp":{}}\n')
    expect((await connectMcp('opencode', NAME, BOARD, new Date(), home)).status).toBe('connected')
  })
})

describe('the review round 39 fixes', () => {
  it('reads a Bearer value with a trailing space as the token it is, and replaces nothing live', async () => {
    installed(true)
    const home = freshHome()
    const live = tokens.mintAgentToken('trailing-space-live').token
    fs.mkdirSync(path.dirname(opencodeFile(home)), { recursive: true })
    fs.writeFileSync(
      opencodeFile(home),
      JSON.stringify({
        mcp: { board: { type: 'remote', url: URL, headers: { Authorization: `Bearer ${live} ` } } },
      }),
    )
    expect((await mcpStatus('opencode', BOARD, home)).entry).toBe('connected')
    expect((await connectMcp('opencode', NAME, BOARD, new Date(), home)).status).toBe('already')
  })

  it('gives a scalar root mcp_servers with = { in a comment the not-a-table reason', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(codexFile(home), 'mcp_servers = 3 # x = {\n')
    const value = await connectMcp('codex', NAME, BOARD, new Date(), home)
    expect(value.reason).toContain('not a table')
    expect(value.reason).not.toContain('written as keys')
  })
})

describe('the review round 40 fixes', () => {
  it('reads a Bearer value with a leading space as the token it is', async () => {
    installed(true)
    const home = freshHome()
    const live = tokens.mintAgentToken('leading-space-live').token
    fs.mkdirSync(path.dirname(opencodeFile(home)), { recursive: true })
    fs.writeFileSync(
      opencodeFile(home),
      JSON.stringify({
        mcp: { board: { type: 'remote', url: URL, headers: { Authorization: ` Bearer ${live}` } } },
      }),
    )
    expect((await mcpStatus('opencode', BOARD, home)).entry).toBe('connected')
    expect((await connectMcp('opencode', NAME, BOARD, new Date(), home)).status).toBe('already')
  })

  it('gives a root mcp_servers string with an unclosed triple quote the not-a-table reason', async () => {
    installed(true)
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(codexFile(home), 'mcp_servers = """x = {\n')
    const value = await connectMcp('codex', NAME, BOARD, new Date(), home)
    expect(value.reason).not.toContain('written as keys')
  })

  it('gives the Claude status of an entry at another address the reason Connect gives', async () => {
    installed(true)
    setState({ registered: 'http://other.example:47100/api/mcp' })
    const status = await mcpStatus('claude', BOARD)
    expect(status.entry).toBe('other')
    expect(status.reason).toContain('another address')
  })
})

describe('the board switched between its local address and the tailnet origin', () => {
  // The board serves TAILNET as its entrance, and BOARD is its local address (config.boardUrl, as the tests set it).
  const TAILNET = 'https://board.example-tailnet.ts.net' as BoardAddress
  const TAILNET_URL = `${TAILNET}/api/mcp`
  const FOREIGN_URL = 'http://old.example:47100/api/mcp'
  let savedOrigin: string | undefined
  let savedBoardUrl: string

  beforeEach(() => {
    savedOrigin = process.env.PUBLIC_ORIGIN
    process.env.PUBLIC_ORIGIN = TAILNET
    resetServedEntrance()
    savedBoardUrl = config.boardUrl
    config.boardUrl = BOARD
    installed(true)
  })

  afterEach(() => {
    if (savedOrigin === undefined) delete process.env.PUBLIC_ORIGIN
    else process.env.PUBLIC_ORIGIN = savedOrigin
    resetServedEntrance()
    config.boardUrl = savedBoardUrl
  })

  /** A Codex entry at `address` whose token signs in, as Connect wrote it. */
  const codexEntryAt = (home: string, address: string) => {
    const token = tokens.mintAgentToken('switch-live').token
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    fs.writeFileSync(
      codexFile(home),
      `[mcp_servers.board]\nurl = "${address}"\nhttp_headers = { Authorization = "Bearer ${token}" }\n`,
    )
  }

  it('(a) replaces a Codex entry at the tailnet origin with the local address when the switch is off', async () => {
    const home = freshHome()
    codexEntryAt(home, TAILNET_URL)
    const value = await connectMcp('codex', NAME, BOARD, new Date(), home)
    expect(value.status).toBe('connected')
    const text = fs.readFileSync(codexFile(home), 'utf8')
    expect(text).toContain(`url = "${URL}"`)
    expect(text).not.toContain(TAILNET_URL)
    expect(text.match(/\[mcp_servers\.board\]/g)).toHaveLength(1)
    expect((await mcpStatus('codex', BOARD, home)).entry).toBe('connected')
  })

  it('(b) replaces a Codex entry at the local address with the tailnet origin when the switch is on', async () => {
    const home = freshHome()
    codexEntryAt(home, URL)
    const value = await connectMcp('codex', NAME, TAILNET, new Date(), home)
    expect(value.status).toBe('connected')
    const text = fs.readFileSync(codexFile(home), 'utf8')
    expect(text).toContain(`url = "${TAILNET_URL}"`)
    expect(text).not.toContain(`url = "${URL}"`)
  })

  it('(a) replaces a Claude Code entry at the tailnet origin: removes it and adds the local address', async () => {
    setState({
      registered: TAILNET_URL,
      scope: 'user',
      header: `Bearer ${tokens.mintAgentToken('switch-live').token}`,
    })
    const value = await connectMcp('claude', NAME, BOARD)
    expect(value.status).toBe('connected')
    expect(runs().map((c) => c.slice(0, 2))).toEqual([
      ['mcp', 'get'],
      ['mcp', 'remove'],
      ['mcp', 'add'],
    ])
    expect(JSON.parse(fs.readFileSync(stateFile, 'utf8')).registered).toBe(URL)
  })

  it('revokes the token the replaced Claude Code entry carried once the new entry is in', async () => {
    const old = tokens.mintAgentToken('switch-old')
    setState({ registered: TAILNET_URL, scope: 'user', header: `Bearer ${old.token}` })
    const value = await connectMcp('claude', NAME, BOARD)
    expect(value.status).toBe('connected')
    const { agentTokenOf } = await import('./credentials')
    const { db } = await import('#/db')
    expect(agentTokenOf(db.$client, old.token)).toBeNull()
    const fresh = headerOf(runs().at(-1)!).replace(/^Authorization: Bearer /, '')
    expect(fresh).not.toBe(old.token)
    expect(agentTokenOf(db.$client, fresh)?.scope).toBe('full')
    expect(JSON.parse(fs.readFileSync(stateFile, 'utf8')).registered).toBe(URL)
  })

  it('revokes the token the replaced Claude Code entry carried when the add fails after the removal', async () => {
    const old = tokens.mintAgentToken('switch-old-failed')
    setState({ registered: TAILNET_URL, scope: 'user', header: `Bearer ${old.token}`, addFails: true })
    const value = await connectMcp('claude', NAME, BOARD)
    expect(value.status).toBe('failed')
    // The replaced entry was removed before the add failed: its token signs in nowhere.
    expect(runs().some((c) => c[1] === 'remove')).toBe(true)
    const { agentTokenOf } = await import('./credentials')
    const { db } = await import('#/db')
    expect(agentTokenOf(db.$client, old.token)).toBeNull()
  })

  it('(b) replaces a Claude Code entry at the local address with the tailnet origin', async () => {
    setState({
      registered: URL,
      scope: 'user',
      header: `Bearer ${tokens.mintAgentToken('switch-live').token}`,
    })
    const value = await connectMcp('claude', NAME, TAILNET)
    expect(value.status).toBe('connected')
    expect(JSON.parse(fs.readFileSync(stateFile, 'utf8')).registered).toBe(TAILNET_URL)
  })

  it("reads a Claude Code entry at the board's other own address as connected, not as another entry", async () => {
    setState({
      registered: TAILNET_URL,
      scope: 'user',
      header: `Bearer ${tokens.mintAgentToken('switch-live').token}`,
    })
    const status = await mcpStatus('claude', BOARD)
    expect(status.entry).toBe('connected')
    expect(status.reason).toBeUndefined()
  })

  it('(c) still refuses a Claude Code entry at a foreign address, and removes nothing', async () => {
    setState({
      registered: FOREIGN_URL,
      scope: 'user',
      header: `Bearer ${tokens.mintAgentToken('switch-live').token}`,
    })
    const value = await connectMcp('claude', NAME, BOARD)
    expect(value.status).toBe('failed')
    expect(value.reason).toContain('another address')
    expect(runs().some((c) => c.includes('remove'))).toBe(false)
    expect(JSON.parse(fs.readFileSync(stateFile, 'utf8')).registered).toBe(FOREIGN_URL)
  })

  it('(c) still refuses a Codex entry at a foreign address, and writes nothing', async () => {
    const home = freshHome()
    fs.mkdirSync(path.dirname(codexFile(home)), { recursive: true })
    const original = `[mcp_servers.board]\nurl = "${FOREIGN_URL}"\n`
    fs.writeFileSync(codexFile(home), original)
    const value = await connectMcp('codex', NAME, BOARD, new Date(), home)
    expect(value.status).toBe('failed')
    expect(value.reason).toContain('Remove that entry')
    expect(fs.readFileSync(codexFile(home), 'utf8')).toBe(original)
  })
})
