import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// The db module opens SQLite at import; point it at a throwaway directory before anything loads it.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-mcp-'))
process.env.DATA_DIR = path.join(tmp, 'data')

const BOARD = 'http://board.test:47100'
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
  if (state.registered) process.stdout.write('board:\\n  Type: http\\n  URL: ' + state.registered + '\\n')
  else { process.stderr.write('No MCP server found with name: board\\n'); process.exit(1) }
} else if (argv[0] === 'mcp' && argv[1] === 'remove') {
  state.registered = null; save()
} else if (argv[0] === 'mcp' && argv[1] === 'add') {
  if (state.addFails) { process.stderr.write('error: could not write ' + argv.join(' ') + '\\n'); process.exit(2) }
  state.registered = argv[argv.indexOf('board') + 1]; save()
  process.stdout.write('Added HTTP MCP server board\\n')
} else { process.stderr.write('unknown ' + argv.join(' ') + '\\n'); process.exit(9) }
`

let connectClaudeMcp: typeof import('./mcpConnect').connectClaudeMcp
let tokens: typeof import('./tokens')
let config: typeof import('./config').config
let api: typeof import('./api').api
let guard: typeof import('./http').api
let savedBin: string
let savedArgs: string[]
const script = path.join(tmp, 'fake-claude.mjs')
const logFile = path.join(tmp, 'claude.log')
const stateFile = path.join(tmp, 'state.json')

const setState = (state: { registered: string | null; addFails?: boolean }) =>
  fs.writeFileSync(stateFile, JSON.stringify({ addFails: false, ...state }))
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
  ;({ connectClaudeMcp } = await import('./mcpConnect'))
  tokens = await import('./tokens')
  ;({ config } = await import('./config'))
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
    const { value, logged } = await captured(() => connectClaudeMcp(NAME, BOARD))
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
    setState({ registered: URL })
    const before = tokens.listAgentTokens().length
    const value = await connectClaudeMcp(NAME, BOARD)
    expect(value.status).toBe('already')
    expect(runs().map((c) => c.slice(0, 2))).toEqual([['mcp', 'get']])
    expect(tokens.listAgentTokens().length).toBe(before)
  })

  it('leaves an entry named board at another address alone: fails with the reason, removes and adds nothing, mints nothing', async () => {
    const other = 'http://old.example:47100/api/mcp'
    setState({ registered: other })
    const before = tokens.listAgentTokens().length
    const value = await connectClaudeMcp(NAME, BOARD)
    expect(value.status).toBe('failed')
    expect(value.reason).toBe(
      'Claude Code already has a board entry at another address, so it was not changed. Remove it with: claude mcp remove board --scope user, then connect again.',
    )
    expect(runs().map((c) => c.slice(0, 2))).toEqual([['mcp', 'get']])
    expect(runs().some((c) => c.includes('remove'))).toBe(false)
    expect(runs().some((c) => c.includes('add'))).toBe(false)
    expect(JSON.parse(fs.readFileSync(stateFile, 'utf8')).registered).toBe(other)
    expect(tokens.listAgentTokens().length).toBe(before)
  })

  it('answers failed with claude stderr, the token cut out of it, when mcp add exits non-zero', async () => {
    setState({ registered: null, addFails: true })
    const { value, logged } = await captured(() => connectClaudeMcp(NAME, BOARD))
    expect(value.status).toBe('failed')
    expect(value.reason).toContain('claude mcp add exited with 2')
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
      const value = await connectClaudeMcp(NAME, BOARD)
      expect(value.status).toBe('failed')
      expect(value.reason).toMatch(/claude/i)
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
