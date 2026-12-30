import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  AGENT_NAME,
  AGENT_NAME_WORDS,
  agentNameOf,
  AGENT_TOKEN_NAME,
  AGENTS,
  boardAddress,
  mcpSetup,
  randomAgentName,
  repoClaudeDir,
  reviewSkillsInstall,
  sessionSkillInstall,
  skillInstall,
  TOKEN_PLACEHOLDER,
} from './agents'
import { goldenRulesSkillInstall } from './agents'
import { AGENT_CLIENTS } from './constants'

const board = 'http://localhost:47100'
const src = `${board}/api/agent-setup/review-skills`
const tailnet = 'https://board.example-tailnet.ts.net'

describe('the address the page writes into its commands', () => {
  it('is the tailnet origin when the switch is on and one is served, else the board address', () => {
    const served = { boardUrl: board, tailnetUrl: tailnet }
    expect(boardAddress(served, true)).toBe(tailnet)
    expect(boardAddress(served, false)).toBe(board)
    const notServed = { boardUrl: board, tailnetUrl: null }
    expect(boardAddress(notServed, true)).toBe(board)
    expect(boardAddress(notServed, false)).toBe(board)
  })
})

describe('the install lines written for the tailnet address', () => {
  // Every URL a line names starts with the origin it is given: none of them is the local board's.
  const onlyTailnet = (text: string) => {
    expect(text).toContain(tailnet)
    expect(text).not.toContain('localhost')
    expect(text).not.toContain('47100')
  }

  it('name the tailnet origin in every MCP setup, for each CLI', () => {
    for (const client of AGENT_CLIENTS) onlyTailnet(mcpSetup(client, tailnet, 'Xy-9_tok').text)
  })

  it('name the tailnet origin in the skill, session, golden rules and review skill lines, in both shells', () => {
    for (const shell of ['bash', 'powershell'] as const) {
      onlyTailnet(reviewSkillsInstall(shell, tailnet, ''))
      onlyTailnet(reviewSkillsInstall(shell, tailnet, '', '/home/me/shop/.claude'))
      for (const client of AGENT_CLIENTS) {
        onlyTailnet(skillInstall(client, shell, tailnet, ''))
        onlyTailnet(sessionSkillInstall(client, shell, tailnet, ''))
        onlyTailnet(goldenRulesSkillInstall(client, shell, tailnet, ''))
      }
    }
  })
})

describe('the review skills install line', () => {
  it('goes to ~/.claude when no folder is given, as it always has', () => {
    expect(reviewSkillsInstall('bash', board, '')).toBe(
      `mkdir -p ~/.claude && curl -fsS -H "Authorization: Bearer <token>" "${src}" | tar -x -C ~/.claude`,
    )
    expect(reviewSkillsInstall('powershell', board, 'Xy-9_tok')).toBe(
      `$t = Join-Path $env:TEMP 'review-skills.tar'; New-Item -ItemType Directory -Force "$HOME\\.claude" | Out-Null; ` +
        `Invoke-WebRequest -UseBasicParsing -Headers @{ Authorization = 'Bearer Xy-9_tok' } '${src}' -OutFile $t; ` +
        `tar -xf $t -C "$HOME\\.claude"; Remove-Item $t`,
    )
  })

  it('installs into the folder CLAUDE_HOME names, as given, in either shell', () => {
    // The folder itself is the target, not a checkout that holds one: nothing is added to it.
    expect(reviewSkillsInstall('bash', board, 'Xy-9_tok', '/srv/claude home')).toBe(
      `mkdir -p '/srv/claude home' && (cd '/srv/claude home' && ` +
        `curl -fsS -H "Authorization: Bearer Xy-9_tok" "${src}" | tar -x)`,
    )
    expect(reviewSkillsInstall('powershell', board, 'Xy-9_tok', '/srv/claude home')).toBe(
      `$t = Join-Path $env:TEMP 'review-skills.tar'; New-Item -ItemType Directory -Force '/srv/claude home' | Out-Null; ` +
        `Invoke-WebRequest -UseBasicParsing -Headers @{ Authorization = 'Bearer Xy-9_tok' } '${src}' -OutFile $t; ` +
        `tar -xf $t -C '/srv/claude home'; Remove-Item $t`,
    )
    const windows = 'D:\\Agents\\claude'
    expect(reviewSkillsInstall('powershell', board, '', windows)).toBe(
      `$t = Join-Path $env:TEMP 'review-skills.tar'; New-Item -ItemType Directory -Force 'D:\\Agents\\claude' | Out-Null; ` +
        `Invoke-WebRequest -UseBasicParsing -Headers @{ Authorization = 'Bearer <token>' } '${src}' -OutFile $t; ` +
        `tar -xf $t -C 'D:\\Agents\\claude'; Remove-Item $t`,
    )
    expect(reviewSkillsInstall('bash', board, '', windows)).toBe(
      `mkdir -p 'D:/Agents/claude' && (cd 'D:/Agents/claude' && ` +
        `curl -fsS -H "Authorization: Bearer <token>" "${src}" | tar -x)`,
    )
    for (const shell of ['bash', 'powershell'] as const)
      expect(reviewSkillsInstall(shell, board, '', windows), shell).not.toMatch(/~\/\.claude|\$HOME/)
  })

  it("finds the repo's .claude the board reads: a Windows path with its own separator, any other with /", () => {
    expect(repoClaudeDir('F:\\Code\\my repo')).toBe('F:\\Code\\my repo\\.claude')
    expect(repoClaudeDir('F:\\Code\\my repo\\')).toBe('F:\\Code\\my repo\\.claude')
    expect(repoClaudeDir('\\\\nas\\code\\repo')).toBe('\\\\nas\\code\\repo\\.claude')
    expect(repoClaudeDir('C:/a/b/')).toBe('C:/a/b/.claude')
    expect(repoClaudeDir('/home/me/repo/')).toBe('/home/me/repo/.claude')
    expect(repoClaudeDir('/home/me/repo')).toBe('/home/me/repo/.claude')
    // On a POSIX board a backslash is part of a folder's name, not a separator.
    expect(repoClaudeDir('/tmp/x/a\\b')).toBe('/tmp/x/a\\b/.claude')
    for (const p of ['/home/me/repo/', '/tmp/x/a\\b', '/tmp/x/a\\b\\'])
      expect(repoClaudeDir(p), p).toBe(path.posix.join(p, '.claude'))
    for (const p of ['F:\\Code\\my repo\\', '\\\\nas\\code\\repo', 'C:/a/b/'])
      expect(path.win32.normalize(repoClaudeDir(p)), p).toBe(path.win32.join(p, '.claude'))
  })

  it("installs into a repo's .claude, the folder one argument however it is spelled", () => {
    const posix = repoClaudeDir('/home/me/my repo/')
    expect(reviewSkillsInstall('bash', board, 'Xy-9_tok', posix)).toBe(
      `mkdir -p '/home/me/my repo/.claude' && (cd '/home/me/my repo/.claude' && ` +
        `curl -fsS -H "Authorization: Bearer Xy-9_tok" "${src}" | tar -x)`,
    )
    expect(reviewSkillsInstall('powershell', board, '', posix)).toBe(
      `$t = Join-Path $env:TEMP 'review-skills.tar'; New-Item -ItemType Directory -Force '/home/me/my repo/.claude' | Out-Null; ` +
        `Invoke-WebRequest -UseBasicParsing -Headers @{ Authorization = 'Bearer <token>' } '${src}' -OutFile $t; ` +
        `tar -xf $t -C '/home/me/my repo/.claude'; Remove-Item $t`,
    )

    const windows = repoClaudeDir('F:\\Code\\my repo')
    expect(reviewSkillsInstall('powershell', board, 'Xy-9_tok', windows)).toContain(
      `New-Item -ItemType Directory -Force 'F:\\Code\\my repo\\.claude' | Out-Null; `,
    )
    expect(reviewSkillsInstall('powershell', board, 'Xy-9_tok', windows)).toContain(
      `tar -xf $t -C 'F:\\Code\\my repo\\.claude'; Remove-Item $t`,
    )
    // In bash the same folder is written with slashes, which Git Bash takes.
    expect(reviewSkillsInstall('bash', board, 'Xy-9_tok', windows)).toBe(
      `mkdir -p 'F:/Code/my repo/.claude' && (cd 'F:/Code/my repo/.claude' && ` +
        `curl -fsS -H "Authorization: Bearer Xy-9_tok" "${src}" | tar -x)`,
    )
    expect(reviewSkillsInstall('bash', board, '', repoClaudeDir('\\\\nas\\code\\repo'))).toContain(
      `(cd '//nas/code/repo/.claude' && `,
    )
  })

  it('keeps quotes, dollars and backslashes in a folder literal in either shell', () => {
    expect(reviewSkillsInstall('bash', board, '', "/home/me/it's $HOME/.claude")).toContain(
      `(cd '/home/me/it'\\''s $HOME/.claude' && `,
    )
    expect(reviewSkillsInstall('bash', board, '', '/home/me/a\\b/.claude')).toContain(
      `(cd '/home/me/a\\b/.claude' && `,
    )
    expect(reviewSkillsInstall('powershell', board, '', "F:\\it's $HOME\\.claude")).toContain(
      `tar -xf $t -C 'F:\\it''s $HOME\\.claude'`,
    )
    const backslash = repoClaudeDir('/tmp/x/a\\b')
    expect(reviewSkillsInstall('bash', board, '', backslash)).toBe(
      `mkdir -p '/tmp/x/a\\b/.claude' && (cd '/tmp/x/a\\b/.claude' && ` +
        `curl -fsS -H "Authorization: Bearer <token>" "${src}" | tar -x)`,
    )
  })

  it("hands a repo's folder to mkdir and cd only: GNU tar would read escapes in it", () => {
    for (const repo of ['/tmp/x/a\\b', '/tmp/x/a\\101z', '/home/me/my repo', 'F:\\Code\\my repo']) {
      const line = reviewSkillsInstall('bash', board, '', repoClaudeDir(repo))
      const folder = line.match(/^mkdir -p ('(?:[^']|'\\'')*') && \(cd /)![1]!
      expect(line, repo).toBe(
        `mkdir -p ${folder} && (cd ${folder} && curl -fsS -H "Authorization: Bearer <token>" "${src}" | tar -x)`,
      )
      expect(line, repo).not.toContain('-C')
    }
  })

  /**
   * Reads one PowerShell single-quoted string at the start of `text` as PowerShell does: any of
   * ' ‘ ’ ‚ ‛ ends it, and two of them in a row stand for the first, literally. Answers the string's
   * value and what follows it.
   */
  const readPowershellString = (text: string) => {
    const quote = /['\u2018\u2019\u201A\u201B]/
    expect(text[0]).toMatch(quote)
    let value = ''
    for (let i = 1; i < text.length; i++) {
      if (!quote.test(text[i]!)) value += text[i]
      else if (quote.test(text[i + 1] ?? '')) value += text[i++]
      else return { value, rest: text.slice(i + 1) }
    }
    throw new Error(`unterminated string in ${text}`)
  }

  it('keeps a folder with typographic quotes one literal PowerShell argument', () => {
    for (const dir of [
      'C:\\Users\\me\\it’s repo\\.claude',
      'C:\\code\\x’; Write-Output INJECTED; ’\\.claude',
      "C:\\code\\‘a’ ‚b‛ 'c'\\.claude",
    ]) {
      const line = reviewSkillsInstall('powershell', board, '', dir)
      const made = readPowershellString(line.slice(line.indexOf('-Force ') + '-Force '.length))
      expect(made.value, dir).toBe(dir)
      expect(made.rest, dir).toMatch(/^ \| Out-Null; Invoke-WebRequest /)
      const extracted = readPowershellString(line.slice(line.indexOf(' -C ') + ' -C '.length))
      expect(extracted, dir).toEqual({ value: dir, rest: '; Remove-Item $t' })
    }
  })
})

describe('the commands the agent token is copied with', () => {
  const token = 'Xy-9_tok'

  it("carries the token in every CLI's MCP setup, and the placeholder until there is one", () => {
    const url = `${board}/api/mcp`
    expect(mcpSetup('claude', board, token)).toEqual({
      kind: 'command',
      text: `claude mcp add --transport http --scope user board ${url} --header "Authorization: Bearer ${token}"`,
    })
    expect(mcpSetup('codex', board, token).text).toBe(
      `[mcp_servers.board]
url = "${url}"
http_headers = { Authorization = "Bearer ${token}" }`,
    )
    expect(JSON.parse(mcpSetup('opencode', board, token).text).mcp.board).toEqual({
      type: 'remote',
      url,
      enabled: true,
      headers: { Authorization: `Bearer ${token}` },
    })
    for (const client of AGENT_CLIENTS)
      expect(mcpSetup(client, board, '').text, client).toContain(`Bearer ${TOKEN_PLACEHOLDER}`)
  })

  it("carries the token in each CLI's skill install line, in bash and PowerShell", () => {
    for (const client of AGENT_CLIENTS) {
      const src = `${board}/api/agent-setup/skill?client=${client}`
      expect(skillInstall(client, 'bash', board, token), client).toContain(
        `curl -fsS -H "Authorization: Bearer ${token}" "${src}" -o `,
      )
      expect(skillInstall(client, 'powershell', board, token), client).toContain(
        `Invoke-WebRequest -UseBasicParsing -Headers @{ Authorization = 'Bearer ${token}' } '${src}'`,
      )
      for (const shell of ['bash', 'powershell'] as const)
        expect(skillInstall(client, shell, board, ''), client).toContain(`Bearer ${TOKEN_PLACEHOLDER}`)
    }
  })
})

describe('the golden rules skill install line', () => {
  it('goes to each CLI skills folder as golden-rules/SKILL.md, in either shell, with the token or its placeholder', () => {
    const url = `${board}/api/agent-setup/golden-rules-skill`
    const folders = {
      claude: { unix: '~/.claude/skills/golden-rules', windows: '$HOME\\.claude\\skills\\golden-rules' },
      codex: { unix: '~/.agents/skills/golden-rules', windows: '$HOME\\.agents\\skills\\golden-rules' },
      opencode: {
        unix: '"${XDG_CONFIG_HOME:-$HOME/.config}"/opencode/skills/golden-rules',
        windows: '$HOME\\.config\\opencode\\skills\\golden-rules',
      },
    }
    for (const client of AGENT_CLIENTS) {
      // Each CLI's own skills folder, the board skill's beside it, with `golden-rules` for its name.
      const dir = AGENTS[client].goldenRulesSkillDir
      expect(dir, client).toEqual(folders[client])
      expect(dir.unix, client).toBe(AGENTS[client].skillDir.unix.replace(/board$/, 'golden-rules'))
      expect(dir.windows, client).toBe(AGENTS[client].skillDir.windows.replace(/board$/, 'golden-rules'))
      expect(goldenRulesSkillInstall(client, 'bash', board, 'Xy-9_tok'), client).toBe(
        `mkdir -p ${dir.unix} && curl -fsS -H "Authorization: Bearer Xy-9_tok" "${url}" -o ${dir.unix}/SKILL.md`,
      )
      expect(goldenRulesSkillInstall(client, 'powershell', board, 'Xy-9_tok'), client).toBe(
        `New-Item -ItemType Directory -Force "${dir.windows}" | Out-Null; ` +
          `Invoke-WebRequest -UseBasicParsing -Headers @{ Authorization = 'Bearer Xy-9_tok' } '${url}' -OutFile "${dir.windows}\\SKILL.md"`,
      )
      for (const shell of ['bash', 'powershell'] as const) {
        const placeholder = goldenRulesSkillInstall(client, shell, board, '')
        expect(placeholder, `${client} ${shell}`).toContain(`Bearer ${TOKEN_PLACEHOLDER}`)
        expect(placeholder, `${client} ${shell}`).toContain(url)
        // The same line as the session skill's, for its own route and folder.
        expect(placeholder, `${client} ${shell}`).toBe(
          sessionSkillInstall(client, shell, board, '')
            .replace('/api/agent-setup/session-skill', '/api/agent-setup/golden-rules-skill')
            .replaceAll(AGENTS[client].sessionSkillDir.unix, dir.unix)
            .replaceAll(AGENTS[client].sessionSkillDir.windows, dir.windows),
        )
      }
    }
  })
})

describe('the session skill install line', () => {
  it('goes to each CLI skills folder as session/SKILL.md, in either shell, with the token or its placeholder', () => {
    const url = `${board}/api/agent-setup/session-skill`
    for (const client of AGENT_CLIENTS) {
      const dir = AGENTS[client].sessionSkillDir
      const bash = sessionSkillInstall(client, 'bash', board, 'Xy-9_tok')
      expect(bash, client).toBe(
        `mkdir -p ${dir.unix} && curl -fsS -H "Authorization: Bearer Xy-9_tok" "${url}" -o ${dir.unix}/SKILL.md`,
      )
      const powershell = sessionSkillInstall(client, 'powershell', board, 'Xy-9_tok')
      expect(powershell, client).toBe(
        `New-Item -ItemType Directory -Force "${dir.windows}" | Out-Null; ` +
          `Invoke-WebRequest -UseBasicParsing -Headers @{ Authorization = 'Bearer Xy-9_tok' } '${url}' -OutFile "${dir.windows}\\SKILL.md"`,
      )
      for (const shell of ['bash', 'powershell'] as const) {
        expect(sessionSkillInstall(client, shell, board, ''), `${client} ${shell}`).toContain(
          `Bearer ${TOKEN_PLACEHOLDER}`,
        )
        expect(sessionSkillInstall(client, shell, board, 'Xy-9_tok'), `${client} ${shell}`).toContain(
          'Bearer Xy-9_tok',
        )
        expect(sessionSkillInstall(client, shell, board, ''), `${client} ${shell}`).toContain(url)
      }
      expect(powershell, client).toContain(`-OutFile "${dir.windows}\\SKILL.md"`)
    }
    // Each CLI's own skills folder, the board skill's beside it, with `session` for its name.
    expect(AGENTS.claude.sessionSkillDir).toEqual({
      unix: '~/.claude/skills/session',
      windows: '$HOME\\.claude\\skills\\session',
    })
    expect(AGENTS.codex.sessionSkillDir.unix).toBe('~/.agents/skills/session')
    expect(AGENTS.opencode.sessionSkillDir.unix).toBe(
      '"${XDG_CONFIG_HOME:-$HOME/.config}"/opencode/skills/session',
    )
  })
})

describe('the OpenCode skill folders in the install lines follow XDG_CONFIG_HOME', () => {
  // The lines are run by a shell on the person's machine: the folder they make is the one OpenCode reads.
  const folderMade = (line: string, env: Record<string, string>) => {
    const mkdir = line.split(' && ')[0]!
    execFileSync('bash', ['-c', mkdir], { env: { PATH: process.env.PATH ?? '', ...env } })
  }

  it('makes each OpenCode skill folder under $XDG_CONFIG_HOME when it is set, and under ~/.config when not', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-xdg-'))
    const home = path.join(root, 'home')
    const xdg = path.join(root, 'xdg')
    fs.mkdirSync(home)
    fs.mkdirSync(xdg)
    try {
      const lines = {
        board: skillInstall('opencode', 'bash', board, 'tok'),
        session: sessionSkillInstall('opencode', 'bash', board, 'tok'),
        goldenRules: goldenRulesSkillInstall('opencode', 'bash', board, 'tok'),
      }
      const names = { board: 'board', session: 'session', goldenRules: 'golden-rules' } as const
      for (const key of Object.keys(lines) as (keyof typeof lines)[]) {
        folderMade(lines[key], { HOME: home, XDG_CONFIG_HOME: xdg })
        expect(fs.existsSync(path.join(xdg, 'opencode', 'skills', names[key])), key).toBe(true)
      }
      // Not set: the folder is ~/.config, as before.
      for (const key of Object.keys(lines) as (keyof typeof lines)[]) {
        folderMade(lines[key], { HOME: home })
        expect(fs.existsSync(path.join(home, '.config', 'opencode', 'skills', names[key])), key).toBe(true)
      }
      // A home folder with a space in it is one folder, not two.
      const spaced = path.join(root, 'home with space')
      fs.mkdirSync(spaced)
      folderMade(lines.board, { HOME: spaced })
      expect(fs.existsSync(path.join(spaced, '.config', 'opencode', 'skills', 'board'))).toBe(true)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})

describe("an agent token's name", () => {
  it('is a random two-word name, a CLI name or any name an agent can go by on the board', () => {
    for (const name of [
      'green-whale',
      'steam-engine',
      'emergent-emotion',
      ...AGENT_CLIENTS,
      'review-bot',
      'builder_2',
      'a.b',
      'x'.repeat(40),
    ])
      expect(AGENT_TOKEN_NAME.test(name), name).toBe(true)
    for (const name of ['', ' claude', 'two words', '-x', '.x', 'a/b', 'é', 'x'.repeat(41)])
      expect(AGENT_TOKEN_NAME.test(name), name).toBe(false)
  })
})

describe('the random name the page starts the agent token with', () => {
  it('is two words in kebab case that pass the agent token name rule', () => {
    for (let i = 0; i < 2000; i++) {
      const name = randomAgentName()
      expect(name, name).toMatch(/^[a-z]+-[a-z]+$/)
      expect(AGENT_TOKEN_NAME.test(name), name).toBe(true)
      expect(name.length, name).toBeLessThanOrEqual(40)
    }
  })

  it('picks each word from its own list, and never a CLI name by default', () => {
    // The first and the last word of each list, at the ends of the random range.
    const { adjectives, nouns } = AGENT_NAME_WORDS
    expect(randomAgentName(() => 0)).toBe(`${adjectives[0]}-${nouns[0]}`)
    expect(randomAgentName(() => 0.999999)).toBe(
      `${adjectives[adjectives.length - 1]}-${nouns[nouns.length - 1]}`,
    )
    const drawn = new Set(Array.from({ length: 500 }, () => randomAgentName()))
    expect(drawn.size).toBeGreaterThan(400)
    for (const client of AGENT_CLIENTS) expect(drawn.has(client)).toBe(false)
  })

  it('has word lists of lowercase letters only, with no repeats, so every pair is a valid name', () => {
    const { adjectives, nouns } = AGENT_NAME_WORDS
    for (const list of [adjectives, nouns]) {
      expect(new Set(list).size).toBe(list.length)
      for (const word of list) expect(word, word).toMatch(/^[a-z]+$/)
    }
    expect(adjectives.length * nouns.length).toBeGreaterThanOrEqual(3000)
  })
})

describe('the name an agent gets from what a person typed', () => {
  it('has hyphens for spaces, and none at its ends', () => {
    expect(agentNameOf(' Mix  engineer ')).toBe('Mix-engineer')
    expect(agentNameOf('reviewer')).toBe('reviewer')
    expect(agentNameOf('   ')).toBe('')
  })

  it('is refused in letters that @name cannot find in a thread', () => {
    for (const name of ['Mix-engineer', 'qa_2', '9lives']) expect(AGENT_NAME.test(name), name).toBe(true)
    for (const name of ['', '-qa', 'Prüfer', 'Звук', 'a.b', 'x'.repeat(41)])
      expect(AGENT_NAME.test(name), name).toBe(false)
  })
})
