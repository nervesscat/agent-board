import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import type { APIRequestContext, Locator, Page } from '@playwright/test'

import {
  AGENTS,
  TOKEN_PLACEHOLDER,
  mcpSetup,
  repoClaudeDir,
  reviewSkillsInstall,
  sessionSkillInstall,
  skillInstall,
} from '#/lib/agents'
import { goldenRulesSkillInstall } from '#/lib/agents'
import { AGENT_CLIENTS } from '#/lib/constants'
import { inDatabase } from './db'
import { e2eEnv } from './env'
import { expect, expectTooltip, ok, test } from './fixtures'

/** The setup mode switch on the page (Automatic is the default): its name in English. */
const MODE = 'Setup mode: automatic or command'
/** A random agent name: two words in kebab case (green-whale). */
const RANDOM_NAME = /^[a-z]+-[a-z]+$/

/**
 * Sets the page to Command, where the copy-and-paste lines and the review skills panel are; a no-op when it is
 * Command already (the choice is remembered in the browser).
 */
async function command(page: Page) {
  const mode = page.getByRole('switch', { name: MODE })
  await expect(mode).toBeVisible()
  if ((await mode.getAttribute('aria-checked')) !== 'true') await mode.click()
  await expect(mode).toHaveAttribute('aria-checked', 'true')
}

test('the shell picked for the install lines is kept in the URL, remembered, and shared by the page', async ({
  page,
}) => {
  const hydration: string[] = []
  page.on('console', (m) => /hydrat/i.test(m.text()) && hydration.push(m.text()))
  const tabs = (name: string) => page.getByRole('tab', { name })
  const bash = 'bash / zsh'
  // The review skills' line at the top, into ~/.claude: the global copy in the run's CLAUDE_HOME may show
  // a line of its own, into that folder.
  const reviewLine = page.getByText(/^\$t = Join-Path .*-C "\$HOME\\\.claude"; Remove-Item \$t$/)

  await page.goto('/agents')
  await command(page)
  await expect(page.getByRole('heading', { name: 'Connect an agent' })).toBeVisible()
  // The skill's install line and the review skills' each have a picker; bash until one is picked.
  await expect(tabs(bash)).toHaveCount(2)
  for (const tab of await tabs(bash).all()) await expect(tab).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByText(/^\$t = Join-Path/)).toHaveCount(0)

  await tabs('PowerShell').first().click()
  await expect(page).toHaveURL(/[?&]shell=powershell(&|$)/)
  // One choice for the page: the review skills' line follows.
  for (const tab of await tabs('PowerShell').all()) await expect(tab).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByText(/^New-Item -ItemType Directory .*\\skills\\board"/)).toBeVisible()
  await expect(reviewLine).toBeVisible()

  await page.reload()
  for (const tab of await tabs('PowerShell').all()) await expect(tab).toHaveAttribute('aria-selected', 'true')
  await expect(reviewLine).toBeVisible()

  // Without one in the URL, the shell this browser remembers comes back, and the URL says so.
  await page.goto('/agents')
  await command(page)
  await expect(page).toHaveURL(/[?&]shell=powershell(&|$)/)
  // The session skill's line is a New-Item too: match the board skill's own line.
  await expect(page.getByText(/^New-Item -ItemType Directory .*\\skills\\board"/)).toBeVisible()
  await tabs(bash).first().click()
  await expect(page).toHaveURL(/[?&]shell=bash(&|$)/)
  await expect(page.getByText(/^\$t = Join-Path/)).toHaveCount(0)

  // A link that names one wins over what is remembered.
  await page.goto('/agents?shell=powershell')
  await command(page)
  for (const tab of await tabs('PowerShell').all()) await expect(tab).toHaveAttribute('aria-selected', 'true')
  await page.goto('/agents')
  await command(page)
  await expect(page).toHaveURL(/[?&]shell=bash(&|$)/)

  expect(hydration).toEqual([])
})

test('the agent token is made by the first copy of its MCP line, under the name the field holds, listed and revoked', async ({
  context,
  page,
  human,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: e2eEnv().baseURL })
  const { boardUrl } = await ok<{ boardUrl: string }>(human.get('/api/agent-setup'))
  const mints: string[] = []
  page.on('request', (r) => {
    if (new URL(r.url()).pathname === '/api/agent-tokens' && r.method() === 'POST') mints.push(r.url())
  })
  const shown = (text: string) => page.getByText(text, { exact: true })
  const tokens = page.getByRole('list', { name: 'Agent tokens' })
  const name = page.getByLabel('Agent name')
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText())

  await page.goto('/agents?shell=bash')
  await command(page)
  await expect(page.getByRole('heading', { name: 'Connect an agent' })).toBeVisible()
  // Nothing is made on load, and there is no button to make one: the name is a random two-word one.
  expect(mints).toHaveLength(0)
  await expect(page.getByRole('button', { name: 'Generate commands' })).toHaveCount(0)
  await expect(name).toHaveValue(RANDOM_NAME)
  await expect(page.getByText('The board makes its token the first time')).toContainText('1 year')
  await expect(page.getByText('The board makes its token the first time')).toContainText('shown only once')
  await expect(page.getByText('The board makes its token the first time')).toContainText('orchestrator')
  await expect(page.locator('main')).not.toContainText(/gate_|gate token|passkey gate/i)

  const names: string[] = []
  for (const client of AGENT_CLIENTS) {
    await page.getByRole('tab', { name: AGENTS[client].label }).click()
    // A fresh random name on each CLI, and the line keeps its placeholder until the first copy.
    await expect(name).toHaveValue(RANDOM_NAME)
    names.push(await name.inputValue())
    await expect(shown(mcpSetup(client, boardUrl, '').text)).toBeVisible()
    const made = await copyMcpLine(page)
    expect(made.name).toBe(names[names.length - 1])
    // The token those commands carry runs and delegates: a copy makes it an orchestrator.
    expect(made.role).toBe('orchestrator')
    expect(mints).toHaveLength(names.length)
    // The copied text carries the token, and so does the line on the page.
    await expect.poll(clipboard).toBe(mcpSetup(client, boardUrl, made.token).text)
    await expect(shown(mcpSetup(client, boardUrl, made.token).text)).toBeVisible()
    await expect(page.getByRole('status').filter({ hasText: 'shown this once' })).toContainText(made.name)
    await expect(page.getByRole('status').filter({ hasText: 'shown this once' })).toContainText(
      'orchestrator',
    )
    // The install lines are not the MCP token's: they wait for a copy, which mints their own.
    for (const line of [
      skillInstall(client, 'bash', boardUrl, ''),
      reviewSkillsInstall('bash', boardUrl, ''),
    ])
      await expect(shown(line)).toBeVisible()
    for (const line of [
      skillInstall(client, 'bash', boardUrl, made.token),
      reviewSkillsInstall('bash', boardUrl, made.token),
    ])
      await expect(shown(line)).toHaveCount(0)
    const listed = tokens.getByRole('listitem').filter({ hasText: made.name }).first()
    await expect(listed).toContainText('never used')
    await expect(listed.getByText('Orchestrator', { exact: true })).toBeVisible()
    // Another copy of the same line carries the same token: no new mint.
    await copyStep1(page).click()
    await expect.poll(clipboard).toBe(mcpSetup(client, boardUrl, made.token).text)
    expect(mints).toHaveLength(names.length)
  }
  // Every CLI started under its own name.
  expect(new Set(names).size).toBe(names.length)

  // Renamed: the next copy makes a token under that name, and its row is that name's.
  await name.fill('review-bot')
  const renamed = await copyMcpLine(page)
  expect(renamed.name).toBe('review-bot')
  await expect.poll(clipboard).toBe(mcpSetup('opencode', boardUrl, renamed.token).text)
  const row = tokens.getByRole('listitem').filter({ hasText: 'review-bot' })
  await expect(row).toContainText('expires')
  await expect(tokens).not.toContainText(renamed.token)
  // A name no agent can go by is not sent: the copy says why and makes nothing.
  await name.fill('two words')
  await copyStep1(page).click()
  await expect(page.getByText('Name the agent first')).toBeVisible()
  expect(mints).toHaveLength(names.length + 1)

  // Revoked: gone from the list here and on the board.
  await name.fill('review-bot')
  await row.getByRole('button', { name: /^Revoke review-bot/ }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Revoke' }).click()
  await expect(row).toHaveCount(0)
  const left = await ok<{ name: string }[]>(human.get('/api/agent-tokens'))
  expect(left.map((t) => t.name)).not.toContain('review-bot')
  expect(JSON.stringify(left)).not.toContain(renamed.token)

  // Shown once: a reload brings the placeholder back and makes nothing.
  await page.reload()
  await expect(page.getByText(/Bearer <token>/).first()).toBeVisible()
  await expect(page.getByText(renamed.token)).toHaveCount(0)
  expect(mints).toHaveLength(names.length + 1)
})

test('the session skill installs from its own line in section 2, which keeps one pair of shell tabs', async ({
  page,
  human,
  agent,
}) => {
  const servedResponse = await human.get('/api/agent-setup/session-skill')
  expect(servedResponse.ok()).toBe(true)
  const served = await servedResponse.text()
  expect(served).toContain('name: session')
  // An agent gets the same bytes.
  expect(await (await agent.get('/api/agent-setup/session-skill')).text()).toBe(served)
  const { boardUrl } = await ok<{ boardUrl: string }>(human.get('/api/agent-setup'))

  await page.goto('/agents?shell=bash')
  await command(page)
  const install = page
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: '2. Install the skill' }) })
  // One shell picker for the section, as before, and the session skill's line beside the board skill's.
  await expect(install.getByRole('tab')).toHaveCount(2)
  // Each of the two says over its line what it installs, and has an icon of its own that says more.
  await expect(install.getByText('/session', { exact: true }).first()).toBeVisible()
  for (const name of ['/session', '/golden-rules'])
    await expect(install.getByRole('button', { name: `About ${name}`, exact: true })).toBeVisible()
  const blocks = install.locator('div.space-y-1').filter({ has: page.locator('pre') })
  // The board skill's line, the session skill's and the golden rules skill's.
  await expect(blocks).toHaveCount(3)
  const lines = blocks.locator('pre')
  await expect(lines.nth(0)).toHaveText(skillInstall('claude', 'bash', boardUrl, ''))
  await expect(lines.nth(1)).toHaveText(sessionSkillInstall('claude', 'bash', boardUrl, ''))

  // The section's picker switches both lines, and neither carries a credential before one is copied.
  await install.getByRole('tab', { name: 'PowerShell' }).click()
  await expect(lines.nth(0)).toHaveText(skillInstall('claude', 'powershell', boardUrl, ''))
  await expect(lines.nth(1)).toHaveText(sessionSkillInstall('claude', 'powershell', boardUrl, ''))
  await install.getByRole('tab', { name: 'bash / zsh' }).click()
  await expect(lines.nth(1)).toHaveText(sessionSkillInstall('claude', 'bash', boardUrl, ''))
  // Copying the session skill's own line mints the short-lived credential, which both lines then carry.
  const { token } = await copyInstallLine(page, blocks.nth(1))
  await expect(lines.nth(0)).toHaveText(skillInstall('claude', 'bash', boardUrl, token))
  await expect(lines.nth(1)).toHaveText(sessionSkillInstall('claude', 'bash', boardUrl, token))

  // Run as shown, into a home of its own: the served bytes, at <skills>/session/SKILL.md.
  // PowerShell's line writes to $HOME, which this run cannot redirect; its shape is checked above.
  if (process.platform !== 'win32') {
    const scratch = await runShownLine(page, blocks.nth(1))
    expect(fs.readFileSync(path.join(scratch, '.claude', 'skills', 'session', 'SKILL.md'), 'utf8')).toBe(
      served,
    )
  }
})

test("a token that answers after the page moved to another CLI never fills that CLI's commands", async ({
  context,
  page,
  human,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: e2eEnv().baseURL })
  const { boardUrl } = await ok<{ boardUrl: string }>(human.get('/api/agent-setup'))
  const shown = (text: string) => page.getByText(text, { exact: true })
  // The POST is held until the page has moved on to Codex.
  let release!: () => void
  const held = new Promise<void>((r) => (release = r))
  let reached!: () => void
  const atBoard = new Promise<void>((r) => (reached = r))
  await page.route('**/api/agent-tokens', async (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    reached()
    await held
    await route.continue()
  })

  await page.goto('/agents?shell=bash')
  await command(page)
  await page.getByRole('tab', { name: AGENTS.claude.label }).click()
  await expect(page.getByLabel('Agent name')).toHaveValue(RANDOM_NAME)
  const answered = page.waitForResponse(
    (r) => new URL(r.url()).pathname === '/api/agent-tokens' && r.request().method() === 'POST',
  )
  await copyStep1(page).click()
  await atBoard
  await page.getByRole('tab', { name: AGENTS.codex.label }).click()
  await expect(page.getByLabel('Agent name')).toHaveValue(RANDOM_NAME)
  release()
  const made = (await (await answered).json()) as { name: string; token: string }

  // What was copied is Claude's line, with its token; the page moved on, so nothing of it shows for Codex.
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(mcpSetup('claude', boardUrl, made.token).text)
  await expect(shown(mcpSetup('codex', boardUrl, '').text)).toBeVisible()
  await expect(page.getByText(made.token)).toHaveCount(0)
  await expect(page.getByRole('status').filter({ hasText: 'shown this once' })).toHaveCount(0)
})

/**
 * Does what an install line does: extracts the served bundle into `claude`, replacing the files of the
 * same name and keeping the rest.
 */
async function install(human: APIRequestContext, claude: string) {
  const tar = await human.get('/api/agent-setup/review-skills')
  expect(tar.ok()).toBe(true)
  fs.writeFileSync(path.join(path.dirname(claude), 'review-skills.tar'), await tar.body())
  fs.mkdirSync(claude, { recursive: true })
  execFileSync('tar', ['-xf', '../review-skills.tar'], { cwd: claude })
}

/**
 * The review bundle as served into `claude`, then drifted: one skill edited, two files never added, and a
 * skill of its own.
 */
async function drifted(human: APIRequestContext, claude: string) {
  await install(human, claude)
  fs.appendFileSync(path.join(claude, 'skills', 'feature-review', 'SKILL.md'), '\nAn older line.\n')
  fs.rmSync(path.join(claude, 'skills', 'todo-review', 'SKILL.md'))
  fs.rmSync(path.join(claude, 'agents', 'todo-review-ticket.md'))
  fs.mkdirSync(path.join(claude, 'skills', 'x'))
  fs.writeFileSync(path.join(claude, 'skills', 'x', 'SKILL.md'), 'Not the bundle.\n')
}

/**
 * A checkout of its own in the run's throwaway folder (a space in its path), holding a drifted copy of
 * the review bundle. `install` does what its install line does.
 */
async function driftedCheckout(human: APIRequestContext) {
  const dir = fs.mkdtempSync(path.join(e2eEnv().root, 'skills repo '))
  execFileSync('git', ['init', '-q'], { cwd: dir })
  const claude = path.join(dir, '.claude')
  await drifted(human, claude)
  return { dir, claude, install: () => install(human, claude) }
}

/** The run board's user-wide .claude (CLAUDE_HOME), emptied: no folder at all. */
function emptyHome() {
  const { claudeHome } = e2eEnv()
  fs.rmSync(path.dirname(claudeHome), { recursive: true, force: true })
  fs.mkdirSync(path.dirname(claudeHome), { recursive: true })
  return claudeHome
}

/** The MCP line's Copy button: the first copy of it makes the page's agent token. */
const copyStep1 = (page: Page) =>
  page
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: '1. Connect the MCP server' }) })
    .getByRole('button', { name: 'Copy', exact: true })

/**
 * Copies the MCP line (Command mode) and returns the token the copy made under the name the field holds: the
 * commands on the page carry it from then on.
 */
async function copyMcpLine(page: Page): Promise<{ name: string; token: string; role: string }> {
  const minted = page.waitForResponse(
    (r) => new URL(r.url()).pathname === '/api/agent-tokens' && r.request().method() === 'POST',
  )
  await copyStep1(page).click()
  const res = await minted
  expect(res.status()).toBe(201)
  return (await res.json()) as { name: string; token: string; role: string }
}

/**
 * Copies the install line `entry` shows and runs it: the PowerShell one on Windows (with Windows' own tar
 * first, as a PowerShell terminal finds it), the bash one elsewhere. The copy mints the line's download
 * credential when the page has none yet, so it never carries the placeholder; a home and a temp folder of
 * its own keep a line for any other folder from reaching the real ones.
 */
async function runShownLine(page: Page, entry: Locator) {
  const shell = process.platform === 'win32' ? 'powershell' : 'bash'
  await page
    .getByRole('tab', { name: shell === 'bash' ? 'bash / zsh' : 'PowerShell' })
    .first()
    .click()
  await entry.getByRole('button', { name: 'Copy', exact: true }).first().click()
  const line = entry.locator('pre').first()
  await expect(line).not.toContainText(TOKEN_PLACEHOLDER)
  const text = (await line.textContent())!
  const scratch = fs.mkdtempSync(path.join(e2eEnv().root, 'shell '))
  if (shell === 'bash') {
    execFileSync('bash', ['-c', text], { cwd: scratch, env: { ...process.env, HOME: scratch } })
  } else {
    const system32 = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', text], {
      cwd: scratch,
      env: { ...process.env, TEMP: scratch, PATH: `${system32};${process.env.PATH}` },
    })
  }
  return scratch
}

/**
 * Copies an install line inside `scope` (the review skills' own line by default) and returns the short-lived
 * download credential that copy minted: every install line on the page carries it from then on.
 */
async function copyInstallLine(page: Page, scope: Locator = page.locator('section#review-skills')) {
  const minted = page.waitForResponse(
    (r) => new URL(r.url()).pathname === '/api/agent-setup/skill-token' && r.request().method() === 'POST',
  )
  await scope.getByRole('button', { name: 'Copy', exact: true }).first().click()
  const res = await minted
  expect(res.status()).toBe(201)
  return (await res.json()) as { token: string; expiresAt: string }
}

/** The bundle as served, file by file: the tar extracted into a folder of its own. */
async function servedBundle(human: APIRequestContext) {
  const claude = path.join(fs.mkdtempSync(path.join(e2eEnv().root, 'served ')), '.claude')
  await install(human, claude)
  const paths = await ok<string[]>(human.get('/api/agent-setup/review-skills?list'))
  return Object.fromEntries(paths.map((p) => [p, fs.readFileSync(path.join(claude, p), 'utf8')]))
}

/** How many lines a text has, line endings aside, as git counts them. */
const lineCount = (text: string) => {
  const lf = text.replace(/\r\n/g, '\n')
  return lf.split('\n').length - (lf.endsWith('\n') ? 1 : 0)
}

/** The button of one file in a copy's list of files not up to date. */
const fileButton = (scope: Locator, file: string) =>
  scope
    .getByRole('list', { name: 'Files not up to date' })
    .getByRole('button', { name: new RegExp(`\\.claude/${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) })

/** The open dialog fits the viewport and scrolls inside, and the page behind it stays where it was. */
async function scrollsInside(page: Page) {
  const dialog = page.getByRole('dialog')
  const box = (await dialog.boundingBox())!
  expect(box.y).toBeGreaterThanOrEqual(0)
  expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize()!.height)
  expect(await dialog.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
  const before = await page.evaluate(() => window.scrollY)
  await dialog.hover()
  await page.mouse.wheel(0, 2000)
  await expect.poll(() => dialog.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
  expect(await page.evaluate(() => window.scrollY)).toBe(before)
}

type Tracking = 'global' | 'repo'
const track = (human: APIRequestContext, skillsTracking: Tracking) =>
  ok<{ skillsTracking: Tracking }>(human.patch('/api/settings', { data: { skillsTracking } }))

test('an agent can neither mint the download credential nor install the skills', async ({ agent }) => {
  const mint = await agent.post('/api/agent-setup/skill-token', { data: {} })
  expect(mint.status()).toBe(403)
  expect((await mint.json()).error).toMatch(/only the human/)
  for (const data of [{ client: 'claude', kind: 'skill' }, { kind: 'review-skills' }]) {
    const install = await agent.post('/api/agent-setup/skill/install', { data })
    expect(install.status()).toBe(403)
    expect((await install.json()).error).toMatch(/only the human/)
  }
})

test('the golden rules skill installs from its own line in section 2 for each CLI, and the review skills carry it', async ({
  page,
  human,
  agent,
}) => {
  const servedResponse = await human.get('/api/agent-setup/golden-rules-skill')
  expect(servedResponse.ok()).toBe(true)
  expect(servedResponse.headers()['content-type']).toBe('text/markdown; charset=utf-8')
  const served = await servedResponse.text()
  expect(served).toMatch(/^---\nname: golden-rules\n/)
  // An agent gets the same bytes, whatever client it names.
  expect(await (await agent.get('/api/agent-setup/golden-rules-skill')).text()).toBe(served)
  expect(await (await agent.get('/api/agent-setup/golden-rules-skill?client=codex')).text()).toBe(served)
  const { boardUrl } = await ok<{ boardUrl: string }>(human.get('/api/agent-setup'))
  const folders = {
    claude: ['.claude', 'skills', 'golden-rules'],
    codex: ['.agents', 'skills', 'golden-rules'],
    opencode: ['.config', 'opencode', 'skills', 'golden-rules'],
  }

  await page.goto('/agents?shell=bash')
  await command(page)
  const install = page
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: '2. Install the skill' }) })
  // Still one shell picker for the section, and the new line right after the session skill's.
  await expect(install.getByRole('tab')).toHaveCount(2)
  await expect(install.getByText('/golden-rules', { exact: true }).first()).toBeVisible()
  await expect(
    install.getByText(
      'the rules agents follow when they build or review anything a person sees or uses. Install skill writes it too.',
    ),
  ).toBeVisible()
  const blocks = install.locator('div.space-y-1').filter({ has: page.locator('pre') })
  await expect(blocks).toHaveCount(3)
  const lines = blocks.locator('pre')
  await page.getByRole('tab', { name: AGENTS.claude.label }).click()
  await expect(lines.nth(0)).toHaveText(skillInstall('claude', 'bash', boardUrl, ''))
  await expect(lines.nth(1)).toHaveText(sessionSkillInstall('claude', 'bash', boardUrl, ''))
  await expect(lines.nth(2)).toHaveText(goldenRulesSkillInstall('claude', 'bash', boardUrl, ''))

  // The section's picker switches it with the other two, and it carries no credential before a copy.
  await install.getByRole('tab', { name: 'PowerShell' }).click()
  await expect(lines.nth(2)).toHaveText(goldenRulesSkillInstall('claude', 'powershell', boardUrl, ''))
  await expect(lines.nth(1)).toHaveText(sessionSkillInstall('claude', 'powershell', boardUrl, ''))
  await install.getByRole('tab', { name: 'bash / zsh' }).click()
  await expect(lines.nth(2)).toHaveText(goldenRulesSkillInstall('claude', 'bash', boardUrl, ''))
  // Copying its own line mints the short-lived credential, which all three lines then carry.
  const { token } = await copyInstallLine(page, blocks.nth(2))
  await expect(lines.nth(0)).toHaveText(skillInstall('claude', 'bash', boardUrl, token))
  await expect(lines.nth(1)).toHaveText(sessionSkillInstall('claude', 'bash', boardUrl, token))
  await expect(lines.nth(2)).toHaveText(goldenRulesSkillInstall('claude', 'bash', boardUrl, token))

  // It follows the CLI picked, and run as shown, into a home of its own, it writes the served bytes at
  // that CLI's <skills>/golden-rules/SKILL.md and nothing else.
  // PowerShell's line writes to $HOME, which this run cannot redirect; its shape is checked above.
  for (const client of AGENT_CLIENTS) {
    await page.getByRole('tab', { name: AGENTS[client].label }).click()
    await expect(blocks).toHaveCount(3)
    await expect(lines.nth(2)).toHaveText(goldenRulesSkillInstall(client, 'bash', boardUrl, token))
    if (process.platform !== 'win32') {
      const scratch = await runShownLine(page, blocks.nth(2))
      const file = path.join(scratch, ...folders[client], 'SKILL.md')
      expect(fs.readFileSync(file, 'utf8'), client).toBe(served)
      const written = fs
        .readdirSync(scratch, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => path.join(e.parentPath, e.name))
      expect(written, client).toEqual([file])
    }
  }

  // The review skills, below, say they carry it and name its file among those they install.
  const review = page.locator('section#review-skills')
  await expect(
    review.getByText('the rules they build and review interfaces by.', { exact: false }),
  ).toBeVisible()
  await expect(review.getByText('/golden-rules', { exact: true })).toBeVisible()
  const paths = await ok<string[]>(human.get('/api/agent-setup/review-skills?list'))
  expect(paths).toContain('skills/golden-rules/SKILL.md')
  await review.getByText(`${paths.length} files it installs`, { exact: true }).click()
  await expect(review.getByText('~/.claude/skills/golden-rules/SKILL.md', { exact: true })).toBeVisible()
  // The bundle's copy is the same text the line downloads.
  expect((await servedBundle(human))['skills/golden-rules/SKILL.md']!.replace(/\r\n/g, '\n')).toBe(served)
})

// Step 2's Install skill writes Claude Code's golden rules skill too, and with CLAUDE_HOME at ~/.claude that file is one
// of the review skills' files. This board's CLAUDE_HOME is not its home's .claude, so the test answers the install and
// the status itself, as that layout would: nothing is written, and the board's own setting is left alone.
test.describe('the review skills on the Connect an agent page, after step 2 installs the board skill', () => {
  test('are read again, and their row shows what that reading says', async ({ page, human }) => {
    const RULES = 'skills/golden-rules/SKILL.md'
    const HOME = '/home/me'
    const real = await ok<{ files: string[] }>(human.get('/api/agent-setup/review-skills/status'))
    expect(real.files).toContain(RULES)
    let written = false
    let reads = 0
    await page.route('**/api/agent-setup/review-skills/status*', (route) => {
      reads++
      return route.fulfill({
        json: {
          files: real.files,
          global: {
            path: `${HOME}/.claude`,
            installTo: null,
            status: written ? 'current' : 'outdated',
            files: real.files.map((file) => ({
              path: file,
              status: file === RULES && !written ? 'outdated' : 'current',
            })),
          },
          repos: [],
        },
      })
    })
    await page.route('**/api/agent-setup/skill/install', (route) => {
      written = true
      return route.fulfill({
        json: {
          at: new Date().toISOString(),
          files: [
            { path: `${HOME}/.claude/skills/board/SKILL.md`, action: 'unchanged' },
            { path: `${HOME}/.claude/${RULES}`, action: 'updated' },
          ],
        },
      })
    })
    // The page tracks the user-wide copy here, whatever another test set on the board.
    await page.route('**/api/settings', async (route) => {
      if (route.request().method() !== 'GET') return route.fallback()
      const response = await route.fetch()
      return route.fulfill({ response, json: { ...(await response.json()), skillsTracking: 'global' } })
    })

    await page.goto('/agents?shell=bash')
    await command(page)
    await page.getByRole('tab', { name: 'Claude Code' }).click()
    const row = page.getByRole('listitem', { name: '~/.claude on this machine' })
    await expect(row).toContainText('Outdated')
    await expect(row).toContainText(`1 of ${real.files.length} files differ or are missing`)
    const before = reads

    const step2 = page
      .locator('section')
      .filter({ has: page.getByRole('heading', { name: '2. Install the skill' }) })
    await step2.getByRole('button', { name: 'Install skill' }).click()
    const card = step2.getByRole('status', { name: 'Installed the board skill' })
    await expect(card).toContainText(`${HOME}/.claude/${RULES}`)
    await expect(card).toContainText('updated')

    await expect.poll(() => reads).toBeGreaterThan(before)
    await expect(row).toContainText('Up to date')
    await expect(row).not.toContainText('Outdated')
    await expect(row).not.toContainText('files differ or are missing')
  })
})

// Which copy the Connect an agent page tracks is one setting for the whole board, and the user-wide .claude is one
// folder: the tests that set either run one after another.
test.describe('the review skills on the Connect an agent page: the copy it tracks, and installing them', () => {
  test.describe.configure({ mode: 'serial' })

  test('Global until another is picked, and kept across reloads and pages', async ({
    page,
    human,
    agent,
  }) => {
    inDatabase((db) => db.prepare("delete from settings where key = 'skillsTracking'").run())
    expect((await ok<{ skillsTracking: Tracking }>(human.get('/api/settings'))).skillsTracking).toBe('global')
    const tab = (name: string) => page.getByRole('tablist', { name: 'Track' }).getByRole('tab', { name })
    const shows = async (tracking: Tracking) => {
      await expect(tab(tracking === 'global' ? 'Global' : 'By repo')).toHaveAttribute('aria-selected', 'true')
      await expect(tab(tracking === 'global' ? 'By repo' : 'Global')).toHaveAttribute(
        'aria-selected',
        'false',
      )
      await expect(page.getByRole('region', { name: 'On this machine' })).toHaveCount(
        tracking === 'global' ? 1 : 0,
      )
      await expect(page.getByRole('region', { name: 'In your repos' })).toHaveCount(
        tracking === 'repo' ? 1 : 0,
      )
    }
    const saved = async (tracking: Tracking) =>
      expect
        .poll(async () => (await ok<{ skillsTracking: Tracking }>(human.get('/api/settings'))).skillsTracking)
        .toBe(tracking)

    await page.goto('/agents')
    await command(page)
    await shows('global')
    await expect(
      page
        .getByRole('region', { name: 'On this machine' })
        .getByRole('listitem', { name: '~/.claude on this machine' }),
    ).toBeVisible()

    // From the keyboard: the arrow moves to By repo, Enter picks it.
    await tab('Global').focus()
    await page.keyboard.press('ArrowRight')
    await expect(tab('By repo')).toBeFocused()
    await page.keyboard.press('Enter')
    await shows('repo')
    await saved('repo')
    await page.reload()
    await shows('repo')

    await tab('Global').click()
    await shows('global')
    await saved('global')
    await page.reload()
    await shows('global')

    // The one choice comes back from another page without a reload.
    await tab('By repo').click()
    await saved('repo')
    await page.evaluate(() => Object.assign(window, { stillHere: true }))
    await page.getByRole('banner').getByRole('link', { name: 'Settings', exact: true }).click()
    await expect(page).toHaveURL(/\/settings(\?|$)/)
    await page.goBack()
    await expect(page).toHaveURL(/^http:\/\/[^/]+\/agents(\?|$)/)
    await expect(page.getByRole('heading', { name: 'Connect an agent' })).toBeVisible()
    await shows('repo')
    expect(await page.evaluate(() => (window as unknown as { stillHere?: boolean }).stillHere)).toBe(true)
    await tab('Global').click()
    await saved('global')
    await shows('global')

    // Agents read the choice; only the human changes it.
    expect((await ok<{ skillsTracking: Tracking }>(agent.get('/api/settings'))).skillsTracking).toBe('global')
    expect((await agent.patch('/api/settings', { data: { skillsTracking: 'repo' } })).status()).toBe(403)
    expect((await human.patch('/api/settings', { data: { skillsTracking: 'both' } })).status()).toBe(400)
    expect((await ok<{ skillsTracking: Tracking }>(human.get('/api/settings'))).skillsTracking).toBe('global')
  })

  test('the global copy: outdated, opened to its files and the install line, up to date once installed', async ({
    page,
    human,
  }) => {
    const claude = emptyHome()
    await drifted(human, claude)
    await track(human, 'global')
    const total = (await ok<string[]>(human.get('/api/agent-setup/review-skills?list'))).length
    const { boardUrl } = await ok<{ boardUrl: string }>(human.get('/api/agent-setup'))
    // The run's CLAUDE_HOME is not ~/.claude: the status says the line installs into it.
    const status = await ok<{ global: object }>(human.get('/api/agent-setup/review-skills/status'))
    expect(status.global).toMatchObject({ path: path.resolve(claude), installTo: path.resolve(claude) })

    await page.goto('/agents?shell=bash')
    await command(page)
    const here = page.getByRole('region', { name: 'On this machine' })
    const entry = here.getByRole('listitem', { name: '~/.claude on this machine' })
    await expect(entry.getByText('Outdated', { exact: true })).toBeVisible()
    await expect(entry.getByText(path.resolve(claude), { exact: true })).toBeVisible()
    await expect(page.getByRole('region', { name: 'In your repos' })).toHaveCount(0)
    await expect(page.getByRole('listitem', { name: / in / })).toHaveCount(0)
    // Said of the folder CLAUDE_HOME names, not of ~/.claude, which the line above still installs into.
    await expect(here).toContainText(
      'The copy in the folder CLAUDE_HOME names on the machine the board runs on',
    )
    await expect(here).not.toContainText('The line above brings it up to date')
    await expect(page.getByText(reviewSkillsInstall('bash', boardUrl, ''), { exact: true })).toBeVisible()

    // Opened: the files that are not current and the line that installs into the folder checked.
    const more = entry.getByRole('button', { name: `3 of ${total} files differ or are missing` })
    await more.click()
    await expect(more).toHaveAttribute('aria-expanded', 'true')
    await expect(entry.getByRole('list', { name: 'Files not up to date' }).getByRole('listitem')).toHaveText([
      /^missing\s*\.claude\/agents\/todo-review-ticket\.md$/,
      /^outdated\s*\.claude\/skills\/feature-review\/SKILL\.md$/,
      /^missing\s*\.claude\/skills\/todo-review\/SKILL\.md$/,
    ])
    const line = (shell: 'bash' | 'powershell', token = '') =>
      entry.getByText(reviewSkillsInstall(shell, boardUrl, token, path.resolve(claude)), { exact: true })
    await expect(line('bash')).toBeVisible()
    await expect(entry.getByRole('button', { name: 'Copy' })).toBeVisible()
    await page.getByRole('tab', { name: 'PowerShell' }).first().click()
    await expect(line('powershell')).toBeVisible()
    // Copying it mints the short-lived credential it then carries.
    const { token } = await copyInstallLine(page, entry)
    await expect(line('powershell', token)).toBeVisible()

    // What the line does, run as shown: the bundle extracted into the folder checked. Checked again, it
    // is up to date and its own skill is still there.
    await runShownLine(page, entry)
    await here.getByRole('button', { name: 'Check again' }).click()
    await expect(entry.getByText('Up to date', { exact: true })).toBeVisible()
    await expect(entry.getByRole('button')).toHaveCount(0)
    expect(fs.readFileSync(path.join(claude, 'skills', 'x', 'SKILL.md'), 'utf8')).toBe('Not the bundle.\n')

    // Nothing there: not installed, said of that folder and not of a repo, with the line that installs
    // into it (the one above would not).
    emptyHome()
    await here.getByRole('button', { name: 'Check again' }).click()
    await expect(entry.getByText('Not installed', { exact: true })).toBeVisible()
    await expect(entry).not.toContainText('in the repo')
    await expect(entry).not.toContainText('Uses the ~/.claude install')
    await expect(
      entry.getByText('The review skills are not installed here yet: this line installs them.'),
    ).toBeVisible()
    await expect(entry.getByRole('button')).toHaveCount(1)
    expect(fs.existsSync(claude)).toBe(false)
    await runShownLine(page, entry)
    await here.getByRole('button', { name: 'Check again' }).click()
    await expect(entry.getByText('Up to date', { exact: true })).toBeVisible()
    emptyHome()
  })

  test("each repo's own copy of the review skills: outdated, opened to its files and line, and up to date once installed", async ({
    page,
    human,
    project,
  }) => {
    await track(human, 'repo')
    const { dir, claude, install } = await driftedCheckout(human)
    await ok(human.post('/api/repos', { data: { projectId: project.id, repoPath: dir, name: 'drifted' } }))
    const total = (await ok<string[]>(human.get('/api/agent-setup/review-skills?list'))).length
    const { boardUrl } = await ok<{ boardUrl: string }>(human.get('/api/agent-setup'))

    await page.goto('/agents?shell=bash')
    await command(page)
    const repos = page.getByRole('region', { name: 'In your repos' })
    const drifted = repos.getByRole('listitem', { name: `drifted in ${project.name}` })
    const plain = repos.getByRole('listitem', { name: `repo in ${project.name}` })
    await expect(drifted.getByText('Outdated', { exact: true })).toBeVisible()
    await expect(drifted.getByText(dir, { exact: true })).toBeVisible()
    await expect(plain.getByText('Not installed in the repo', { exact: true })).toBeVisible()
    await expect(plain.getByText('Uses the ~/.claude install.')).toBeVisible()
    await expect(plain.getByRole('button')).toHaveCount(0)
    await expect(repos.getByText(/^\$t = Join-Path|^mkdir -p/)).toHaveCount(0)

    // Opened: the files that are not current and the line that installs into this repo's .claude.
    const more = drifted.getByRole('button', { name: `3 of ${total} files differ or are missing` })
    await more.click()
    await expect(more).toHaveAttribute('aria-expanded', 'true')
    const files = drifted.getByRole('list', { name: 'Files not up to date' }).getByRole('listitem')
    await expect(files).toHaveText([
      /^missing\s*\.claude\/agents\/todo-review-ticket\.md$/,
      /^outdated\s*\.claude\/skills\/feature-review\/SKILL\.md$/,
      /^missing\s*\.claude\/skills\/todo-review\/SKILL\.md$/,
    ])
    const line = (shell: 'bash' | 'powershell', token = '') =>
      drifted.getByText(reviewSkillsInstall(shell, boardUrl, token, repoClaudeDir(dir)), { exact: true })
    await expect(line('bash')).toBeVisible()
    await expect(drifted.getByRole('button', { name: 'Copy' })).toBeVisible()
    // The page's one shell picker and its token fill it in.
    await page.getByRole('tab', { name: 'PowerShell' }).first().click()
    await expect(line('powershell')).toBeVisible()
    await expect(page.getByRole('tab', { name: 'PowerShell' })).toHaveCount(2)
    const { token } = await copyInstallLine(page, drifted)
    await expect(line('powershell', token)).toBeVisible()
    await expect(
      page.getByText(/replacing files of the same name and keeping the rest/),
      'the list says what the line does',
    ).toBeVisible()

    // What the line does: the bundle extracted into the repo's .claude. Checked again, it is up to date
    // and its own skill is still there.
    await install()
    await repos.getByRole('button', { name: 'Check again' }).click()
    await expect(drifted.getByText('Up to date', { exact: true })).toBeVisible()
    await expect(drifted.getByRole('button')).toHaveCount(0)
    await expect(repos.getByText(/^\$t = Join-Path|^mkdir -p/)).toHaveCount(0)
    expect(fs.readFileSync(path.join(claude, 'skills', 'x', 'SKILL.md'), 'utf8')).toBe('Not the bundle.\n')

    // Every repo row names its project, the board-wide list On Connect.
    await page.reload()
    await expect(drifted).toContainText(project.name)
    await expect(plain).toBeVisible()
  })

  test('a stale file in the global copy opens to what the line would change in it, read anew each time', async ({
    page,
    human,
  }) => {
    const errors: string[] = []
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
    const claude = emptyHome()
    await drifted(human, claude)
    await track(human, 'global')
    const served = await servedBundle(human)

    await page.goto('/agents?shell=bash')
    await command(page)
    const here = page.getByRole('region', { name: 'On this machine' })
    const entry = here.getByRole('listitem', { name: '~/.claude on this machine' })
    await entry.getByRole('button', { name: /files differ or are missing$/ }).click()
    const list = entry.getByRole('list', { name: 'Files not up to date' })
    const stale = [
      'agents/todo-review-ticket.md',
      'skills/feature-review/SKILL.md',
      'skills/todo-review/SKILL.md',
    ]
    await expect(list.getByRole('listitem')).toHaveCount(3)
    for (const [i, p] of stale.entries())
      await expect(list.getByRole('listitem').nth(i).getByRole('button')).toHaveAccessibleName(
        new RegExp(`\\.claude/${p.replace(/\./g, '\\.')}$`),
      )

    // The edited skill: the extra line in the installed copy is removed, in a hunk near the end, with the
    // installed file as the old side and the served one as the new.
    const file = fileButton(entry, 'skills/feature-review/SKILL.md')
    await file.click()
    const dialog = page.getByRole('dialog')
    await expect(
      dialog.getByRole('heading', { name: '.claude/skills/feature-review/SKILL.md' }),
    ).toBeVisible()
    const installed = path.join(path.resolve(claude), 'skills', 'feature-review', 'SKILL.md')
    await expect(dialog.locator('[data-line="header"]')).toHaveText([
      `--- a/${installed.replace(/^\/+/, '')}`,
      '+++ b/skills/feature-review/SKILL.md (served by the board)',
    ])
    await expect(dialog.locator('[data-line="hunk"]')).toHaveText([/^@@ -\d+,5 \+\d+,3 @@$/])
    await expect(dialog.locator('[data-line="del"]').last()).toHaveText(/^\d+\s*-An older line\.$/)
    await expect(dialog.locator('[data-line="add"]')).toHaveCount(0)
    // Three lines of context and the two removed, not the whole file.
    await expect(dialog.locator('[data-line="context"]')).toHaveCount(3)
    await expect(dialog.locator('[data-line="del"]')).toHaveCount(2)

    // Escape closes it, back on the file; from the keyboard it opens again, and Close closes it.
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(file).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await page.keyboard.press('Tab')
    await expect(file).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(dialog.locator('[data-line="del"]')).toHaveCount(2)
    await dialog.getByRole('button', { name: 'Close' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(file).toBeFocused()
    await expect(list.getByRole('listitem')).toHaveCount(3)
    await expect(entry.getByText(/^mkdir -p/)).toBeVisible()

    // A missing file: all of the served one added, from /dev/null. Long, it scrolls inside the dialog only.
    await fileButton(entry, 'skills/todo-review/SKILL.md').click()
    await expect(dialog.getByRole('heading', { name: '.claude/skills/todo-review/SKILL.md' })).toBeVisible()
    await expect(dialog.locator('[data-line="header"]').first()).toHaveText('--- /dev/null')
    const lines = lineCount(served['skills/todo-review/SKILL.md']!)
    await expect(dialog.locator('[data-line="hunk"]')).toHaveText([`@@ -0,0 +1,${lines} @@`])
    await expect(dialog.locator('[data-line="add"]')).toHaveCount(lines)
    await expect(dialog.locator('[data-line="del"]')).toHaveCount(0)
    await scrollsInside(page)
    await page.keyboard.press('Escape')

    // Installed since the list was read: pressed again, the file shows no changes, not the earlier diff.
    await install(human, claude)
    await file.click()
    await expect(dialog.getByText('No changes: the installed copy is up to date')).toBeVisible()
    await expect(dialog.locator('[data-line]')).toHaveCount(0)
    await page.keyboard.press('Escape')

    // A folder where a file should be: outdated, and the dialog says it can't be read.
    const checklists = path.join(claude, 'skills', 'feature-review', 'checklists.md')
    fs.rmSync(checklists)
    fs.mkdirSync(checklists)
    await here.getByRole('button', { name: 'Check again' }).click()
    await expect(list.getByRole('listitem')).toHaveText([
      /^outdated\s*\.claude\/skills\/feature-review\/checklists\.md$/,
    ])
    await fileButton(entry, 'skills/feature-review/checklists.md').click()
    await expect(
      dialog.getByText(/The installed copy can.t be read as text \(a folder is in its place\)/),
    ).toBeVisible()
    await expect(dialog.getByText('Loading…')).toHaveCount(0)
    await expect(dialog.locator('[data-line]')).toHaveCount(0)
    expect(errors).toEqual([])
  })

  test("a stale file in a repo's own copy opens to the diff of that repo's .claude", async ({
    page,
    human,
    project,
  }) => {
    await drifted(human, emptyHome())
    await track(human, 'repo')
    const { dir, claude } = await driftedCheckout(human)
    await ok(human.post('/api/repos', { data: { projectId: project.id, repoPath: dir, name: 'drifted' } }))
    const served = await servedBundle(human)

    await page.goto('/agents?shell=bash')
    await command(page)
    const entry = page
      .getByRole('region', { name: 'In your repos' })
      .getByRole('listitem', { name: `drifted in ${project.name}` })
    await entry.getByRole('button', { name: /files differ or are missing$/ }).click()
    await fileButton(entry, 'skills/feature-review/SKILL.md').click()
    const dialog = page.getByRole('dialog')
    await expect(
      dialog.getByRole('heading', { name: '.claude/skills/feature-review/SKILL.md' }),
    ).toBeVisible()
    const installed = path.join(claude, 'skills', 'feature-review', 'SKILL.md')
    const old = dialog.locator('[data-line="header"]').first()
    await expect(old).toHaveText(`--- a/${installed.replace(/^\/+/, '')}`)
    await expect(old).not.toContainText(e2eEnv().claudeHome.replace(/^\/+/, ''))
    await expect(dialog.locator('[data-line="del"]').last()).toHaveText(/-An older line\.$/)
    await expect(dialog.locator('[data-line="add"]')).toHaveCount(0)
    await dialog.getByRole('button', { name: 'Close' }).click()

    await fileButton(entry, 'agents/todo-review-ticket.md').click()
    await expect(dialog.locator('[data-line="header"]').first()).toHaveText('--- /dev/null')
    await expect(dialog.locator('[data-line="add"]')).toHaveCount(
      lineCount(served['agents/todo-review-ticket.md']!),
    )
    await expect(dialog.locator('[data-line="del"]')).toHaveCount(0)
  })

  test('a diff left open closes once its file is up to date, and never opens again by itself', async ({
    page,
    human,
  }) => {
    const claude = emptyHome()
    await drifted(human, claude)
    await track(human, 'global')
    const served = await servedBundle(human)
    const skill = path.join(claude, 'skills', 'feature-review', 'SKILL.md')
    const diffs: string[] = []
    page.on('request', (r) => r.url().includes('/review-skills/diff') && diffs.push(r.url()))
    // The page reads the copies again when it is shown again (the user back from the terminal), once the
    // last read is older than the board's 5 seconds: time is moved on rather than waited for.
    await page.clock.install()
    const backToThePage = async () => {
      await page.clock.fastForward(6_000)
      await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')))
    }

    await page.goto('/agents?shell=bash')
    await command(page)
    const entry = page.getByRole('listitem', { name: '~/.claude on this machine' })
    const dialog = page.getByRole('dialog')
    await entry.getByRole('button', { name: /files differ or are missing$/ }).click()
    const files = entry.getByRole('list', { name: 'Files not up to date' }).getByRole('listitem')

    // The file is brought up to date while its diff is open; the copy still has others to install.
    await fileButton(entry, 'skills/feature-review/SKILL.md').click()
    await expect(dialog.locator('[data-line="del"]')).toHaveCount(2)
    fs.writeFileSync(skill, served['skills/feature-review/SKILL.md']!)
    await backToThePage()
    await expect(dialog).toHaveCount(0)
    await expect(files).toHaveCount(2)

    // The whole copy brought up to date while a diff is open.
    await fileButton(entry, 'skills/todo-review/SKILL.md').click()
    await expect(dialog.locator('[data-line="add"]').first()).toBeVisible()
    await install(human, claude)
    await backToThePage()
    await expect(dialog).toHaveCount(0)
    await expect(entry.getByText('Up to date', { exact: true })).toBeVisible()

    // Outdated again: the list is there to press, and no diff opens or is asked for until one is pressed.
    const asked = diffs.length
    fs.appendFileSync(skill, '\nAn older line.\n')
    await page.getByRole('button', { name: 'Check again' }).click()
    await expect(entry.getByText('Outdated', { exact: true })).toBeVisible()
    await backToThePage()
    await expect(entry.getByRole('button', { name: /files differ or are missing$/ })).toBeVisible()
    await expect(dialog).toHaveCount(0)
    expect(diffs).toHaveLength(asked)
    // Nor is the page left behind a dialog: the list is as it was, and still answers.
    const more = entry.getByRole('button', { name: /files differ or are missing$/ })
    await expect(files).toHaveText([/^outdated\s*\.claude\/skills\/feature-review\/SKILL\.md$/])
    await more.click()
    await expect(more).toHaveAttribute('aria-expanded', 'false')
  })

  test('added and removed lines are told apart by sign and colour, in light and in dark', async ({
    page,
    human,
  }) => {
    const claude = emptyHome()
    await drifted(human, claude)
    // One line edited near the top as well: removed, added and unchanged lines in one view.
    const skill = path.join(claude, 'skills', 'feature-review', 'SKILL.md')
    const text = fs.readFileSync(skill, 'utf8')
    const first = text.split('\n').find((l) => l.trim().length > 20)!
    fs.writeFileSync(skill, text.replace(first, `${first} (edited)`))
    await track(human, 'global')

    const looks: Record<string, Record<string, { bg: string; color: string }>> = {}
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      await page.goto('/agents?shell=bash')
      await command(page)
      if (colorScheme === 'dark') await expect(page.locator('html')).toHaveClass(/\bdark\b/)
      const entry = page.getByRole('listitem', { name: '~/.claude on this machine' })
      await entry.getByRole('button', { name: /files differ or are missing$/ }).click()
      await fileButton(entry, 'skills/feature-review/SKILL.md').click()
      const dialog = page.getByRole('dialog')
      await expect(dialog.locator('[data-line="add"]')).toHaveCount(1)
      const look = async (kind: string) => {
        const row = dialog.locator(`[data-line="${kind}"]`).first()
        await expect(row, kind).toHaveCSS('font-family', /mono/i)
        return row.evaluate((el) => {
          const s = getComputedStyle(el)
          return { bg: s.backgroundColor, color: s.color }
        })
      }
      looks[colorScheme] = { add: await look('add'), del: await look('del'), context: await look('context') }
      await expect(dialog.locator('[data-line="add"]').first()).toContainText(`+${first}`)
      await expect(dialog.locator('[data-line="del"]').first()).toContainText(`-${first} (edited)`)
      const { add, del, context } = looks[colorScheme]!
      expect(add.bg, colorScheme).not.toBe(context.bg)
      expect(add.bg, colorScheme).not.toBe(del.bg)
      expect(del.bg, colorScheme).not.toBe(context.bg)
      expect(add.color, colorScheme).not.toBe(del.color)
    }
    // The added lines' text follows the theme, as the board's other green does.
    expect(looks.dark!.add.color).not.toBe(looks.light!.add.color)
    expect(looks.dark!.context.color).not.toBe(looks.light!.context.color)
  })

  test('copying an install line mints one download credential, and every install line then carries it', async ({
    page,
    human,
    context,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: e2eEnv().baseURL })
    const { boardUrl } = await ok<{ boardUrl: string }>(human.get('/api/agent-setup'))
    const claude = emptyHome()
    await track(human, 'global')
    const mints: string[] = []
    page.on('request', (r) => {
      if (new URL(r.url()).pathname === '/api/agent-setup/skill-token' && r.method() === 'POST')
        mints.push(r.url())
    })
    const copy = async (scope: Locator) => {
      const answered = page.waitForResponse(
        (r) =>
          new URL(r.url()).pathname === '/api/agent-setup/skill-token' && r.request().method() === 'POST',
      )
      await scope.getByRole('button', { name: 'Copy', exact: true }).click()
      return (await (await answered).json()) as { token: string; expiresAt: string }
    }

    await page.goto('/agents?shell=bash')
    await command(page)
    await expect(page.getByRole('heading', { name: 'Connect an agent' })).toBeVisible()
    await page.getByRole('tab', { name: AGENTS.claude.label }).click()
    // Nothing is minted on load: the lines say <token>.
    await expect(page.getByText(skillInstall('claude', 'bash', boardUrl, ''), { exact: true })).toBeVisible()
    await expect(page.getByText(reviewSkillsInstall('bash', boardUrl, ''), { exact: true })).toBeVisible()
    expect(mints).toHaveLength(0)

    // The first copy mints one, and the clipboard carries it.
    // Section 2 holds the board skill's line and the session skill's: the copy is the board skill's, its first block.
    const step2 = page
      .locator('section')
      .filter({ has: page.getByRole('heading', { name: '2. Install the skill' }) })
      .locator('div.space-y-1')
      .filter({ has: page.locator('pre') })
      .first()
    const { token, expiresAt } = await copy(step2)
    expect(mints).toHaveLength(1)
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe(skillInstall('claude', 'bash', boardUrl, token))
    // Every install line on the page carries it, with when it expires.
    await expect(
      page.getByText(skillInstall('claude', 'bash', boardUrl, token), { exact: true }),
    ).toBeVisible()
    await expect(page.getByText(reviewSkillsInstall('bash', boardUrl, token), { exact: true })).toBeVisible()
    await expect(
      page.getByText(reviewSkillsInstall('bash', boardUrl, token, claude), { exact: true }),
    ).toBeVisible()
    const note = page.getByRole('status').filter({ hasText: 'about ten minutes' })
    await expect(note).toBeVisible()
    await expect(note.locator('time')).toHaveAttribute('datetime', expiresAt)
    // Another line's copy reuses it: one mint for the visit.
    const step3 = page.locator('section#review-skills')
    await step3.getByRole('button', { name: 'Copy', exact: true }).first().click()
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe(reviewSkillsInstall('bash', boardUrl, token))
    expect(mints).toHaveLength(1)
    // It is kept as its hash only.
    const row = inDatabase(
      (db) =>
        db.prepare('select token_hash from skill_tokens order by id desc limit 1').get() as {
          token_hash: string
        },
    )
    expect(row.token_hash).toBe(createHash('sha256').update(token).digest('hex'))

    // Ten minutes on the page's clock, that credential has expired: the next copy makes a new one instead
    // of copying the dead one, and every line on the page carries the new one.
    await page.clock.install()
    await page.clock.fastForward(Date.parse(expiresAt) - Date.now() + 2_000)
    const fresh = await copy(step2)
    expect(mints).toHaveLength(2)
    expect(fresh.token).not.toBe(token)
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe(skillInstall('claude', 'bash', boardUrl, fresh.token))
    await expect(
      page.getByText(skillInstall('claude', 'bash', boardUrl, token), { exact: true }),
    ).toHaveCount(0)
    await expect(
      page.getByText(skillInstall('claude', 'bash', boardUrl, fresh.token), { exact: true }),
    ).toBeVisible()
    await expect(
      page.getByText(reviewSkillsInstall('bash', boardUrl, fresh.token), { exact: true }),
    ).toBeVisible()
    await expect(note.locator('time')).toHaveAttribute('datetime', fresh.expiresAt)
  })

  test("a repo's own install line mints the page's credential too", async ({
    page,
    human,
    project,
    context,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: e2eEnv().baseURL })
    const { boardUrl } = await ok<{ boardUrl: string }>(human.get('/api/agent-setup'))
    const { dir } = await driftedCheckout(human)
    await ok(human.post('/api/repos', { data: { projectId: project.id, repoPath: dir, name: 'mint line' } }))
    await track(human, 'repo')
    await page.goto('/agents?shell=bash')
    await command(page)
    const entry = page
      .getByRole('region', { name: 'In your repos' })
      .getByRole('listitem', { name: `mint line in ${project.name}` })
    await entry.getByRole('button', { name: /files differ or are missing$/ }).click()
    const line = entry.getByText(reviewSkillsInstall('bash', boardUrl, '', repoClaudeDir(dir)), {
      exact: true,
    })
    await expect(line).toBeVisible()
    const mints: string[] = []
    page.on('request', (r) => {
      if (new URL(r.url()).pathname === '/api/agent-setup/skill-token' && r.method() === 'POST')
        mints.push(r.url())
    })
    const answered = page.waitForResponse(
      (r) => new URL(r.url()).pathname === '/api/agent-setup/skill-token' && r.request().method() === 'POST',
    )
    await entry.getByRole('button', { name: 'Copy', exact: true }).click()
    const { token } = (await (await answered).json()) as { token: string }
    expect(mints).toHaveLength(1)
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe(reviewSkillsInstall('bash', boardUrl, token, repoClaudeDir(dir)))
    // The page's other lines carry the same one.
    await expect(page.getByText(reviewSkillsInstall('bash', boardUrl, token), { exact: true })).toBeVisible()
    await expect(
      page.getByText(skillInstall('claude', 'bash', boardUrl, token), { exact: true }),
    ).toBeVisible()
  })

  // The Install skill button of step 2 writes the picked CLI's board skill and the golden rules skill beside it.
  for (const [client, folder] of [
    ['claude', ['.claude']],
    ['codex', ['.agents']],
  ] as const)
    test(`the board skill button installs it and the golden rules skill for ${AGENTS[client].label} under the home the board runs as, saying where, when and what`, async ({
      page,
      human,
    }) => {
      const { home } = e2eEnv()
      fs.rmSync(path.join(home, ...folder), { recursive: true, force: true })
      const { boardUrl } = await ok<{ boardUrl: string }>(human.get('/api/agent-setup'))
      const tokensBefore = (await ok<unknown[]>(human.get('/api/agent-tokens'))).length
      const served = await (await human.get(`/api/agent-setup/skill?client=${client}`)).text()
      const servedRules = await (await human.get('/api/agent-setup/golden-rules-skill')).text()

      await page.goto('/agents?shell=bash')
      await command(page)
      await page.getByRole('tab', { name: AGENTS[client].label }).click()
      const step2 = page
        .locator('section')
        .filter({ has: page.getByRole('heading', { name: '2. Install the skill' }) })
      await expect(step2).toContainText('Install skill writes it too.')
      const answered = page.waitForResponse(
        (r) =>
          new URL(r.url()).pathname === '/api/agent-setup/skill/install' && r.request().method() === 'POST',
      )
      await step2.getByRole('button', { name: 'Install skill' }).click()
      const made = (await (await answered).json()) as {
        at: string
        files: { path: string; action: string }[]
      }
      const file = path.join(home, ...folder, 'skills', 'board', 'SKILL.md')
      const rules = path.join(home, ...folder, 'skills', 'golden-rules', 'SKILL.md')
      expect(made.files).toEqual([
        { path: file, action: 'created' },
        { path: rules, action: 'created' },
      ])
      const card = step2.getByRole('status', { name: 'Installed the board skill' })
      const listed = card.getByRole('list', { name: 'Installed files' }).getByRole('listitem')
      await expect(listed).toHaveCount(2)
      await expect(listed.nth(0)).toContainText(file)
      await expect(listed.nth(0)).toContainText('created')
      await expect(listed.nth(1)).toContainText(rules)
      await expect(listed.nth(1)).toContainText('created')
      await expect(card.locator('time')).toHaveAttribute('datetime', made.at)
      expect(fs.readFileSync(file, 'utf8')).toBe(served)
      expect(fs.readFileSync(rules, 'utf8')).toBe(servedRules)
      // The copy line stays beside it, for another machine, and the button reads Update skill now.
      await expect(page.getByText(skillInstall(client, 'bash', boardUrl, ''), { exact: true })).toBeVisible()
      await expect(step2.getByRole('button', { name: 'Update skill' })).toBeVisible()
      // Neither press needs a token: the agent tokens are as they were.
      expect((await ok<unknown[]>(human.get('/api/agent-tokens'))).length).toBe(tokensBefore)
    })

  test('the review skills button installs the bundle, then reads Update skill, and adds no agent token', async ({
    page,
    human,
  }) => {
    const { claudeHome } = e2eEnv()
    emptyHome()
    const tokensBefore = (await ok<unknown[]>(human.get('/api/agent-tokens'))).length
    const served = await servedBundle(human)
    const paths = Object.keys(served)

    await page.goto('/agents?shell=bash')
    await command(page)
    const step3 = page.locator('section#review-skills')
    const button = step3.getByRole('button', { name: 'Install skill' })
    await expect(button).toBeVisible()
    const answered = page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === '/api/agent-setup/skill/install' && r.request().method() === 'POST',
    )
    await button.click()
    const made = (await (await answered).json()) as { at: string; files: { path: string; action: string }[] }
    expect(made.files.map((f) => f.path)).toEqual(paths.map((p) => path.join(claudeHome, ...p.split('/'))))
    const card = step3.getByRole('status', { name: 'Installed the review skills' })
    await expect(card.getByRole('listitem')).toHaveCount(paths.length)
    await expect(card.locator('time')).toHaveAttribute('datetime', made.at)
    for (const p of paths)
      expect(fs.readFileSync(path.join(claudeHome, ...p.split('/')), 'utf8'), p).toBe(served[p])
    // The status read again after the install turns the button into Update skill.
    await expect(step3.getByRole('button', { name: 'Update skill' })).toBeVisible()
    // Nothing was added to the agent tokens, and no token was needed.
    expect((await ok<unknown[]>(human.get('/api/agent-tokens'))).length).toBe(tokensBefore)
  })

  test('a forced failure names the path and the status, says what to check and offers Retry; the line stays', async ({
    page,
    human,
  }) => {
    const { claudeHome } = e2eEnv()
    const dir = path.dirname(claudeHome)
    fs.rmSync(dir, { recursive: true, force: true })
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(claudeHome, 'not a folder\n')
    // The first file the bundle writes, as the tar lays it out.
    const paths = await ok<string[]>(human.get('/api/agent-setup/review-skills?list'))
    const target = path.join(claudeHome, ...paths[0]!.split('/'))
    const posts: string[] = []
    page.on('request', (r) => {
      if (new URL(r.url()).pathname === '/api/agent-setup/skill/install' && r.method() === 'POST')
        posts.push(r.url())
    })
    try {
      await page.goto('/agents?shell=bash')
      await command(page)
      const step3 = page.locator('section#review-skills')
      await step3.getByRole('button', { name: 'Install skill' }).click()
      const card = step3.getByRole('alert', { name: 'Could not install the review skills' })
      await expect(card).toContainText('HTTP 500')
      await expect(card).toContainText(target)
      await expect(card).toContainText('belongs to the user the board runs as')
      await expect(card.getByRole('button', { name: 'Retry' })).toBeVisible()
      // The copy line is still on the page, for another machine.
      await expect(step3.getByText(/api\/agent-setup\/review-skills/).first()).toBeVisible()
      const again = page.waitForResponse(
        (r) =>
          new URL(r.url()).pathname === '/api/agent-setup/skill/install' && r.request().method() === 'POST',
      )
      await card.getByRole('button', { name: 'Retry' }).click()
      expect((await again).status()).toBe(500)
      expect(posts).toHaveLength(2)
      await expect(card).toBeVisible()
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  test("a project's Team page offers the default agents while any is missing, and says where their skills install", async ({
    page,
    project,
  }) => {
    const errors: string[] = []
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
    await page.goto(`/projects/${project.id}/agents`)
    await expect(page.getByRole('heading', { name: 'Team' })).toBeVisible()
    const cycle = page.getByRole('region', { name: 'Default agents' })
    await expectTooltip(
      cycle.getByRole('button', { name: 'About Default agents' }),
      /^They write the spec, build the change, .*install on Connect an agent\.$/,
    )
    // No install surface of its own: no name field, no token, no install line, no Track toggle.
    await expect(page.getByLabel('Agent name')).toHaveCount(0)
    await expect(page.getByRole('tablist', { name: 'Track' })).toHaveCount(0)
    await expect(page.getByText(/mkdir -p|Join-Path/)).toHaveCount(0)
    // The cycle's agents still add from here; with nothing left to add, the offer is gone.
    await cycle.getByRole('button', { name: 'Add the default agents' }).click()
    const spec = page.getByRole('listitem').filter({ has: page.getByRole('button', { name: 'Remove spec' }) })
    await expect(spec).toBeVisible()
    await expect(cycle).toHaveCount(0)
    // An agent's texts are folded under their names, one open at a time.
    const instructions = spec.getByRole('button', { name: 'Instructions' })
    await expect(spec.getByRole('region')).toHaveCount(0)
    await instructions.click()
    await expect(spec.getByRole('region', { name: 'Instructions' })).toBeVisible()
    await spec.getByRole('button', { name: 'When to delegate' }).click()
    await expect(spec.getByRole('region', { name: 'When to delegate' })).toBeVisible()
    await expect(spec.getByRole('region')).toHaveCount(1)
    await expect(instructions).toHaveAttribute('aria-expanded', 'false')
    // Nothing was handed off yet: there are no figures to show.
    await expect(page.getByTestId('send-back-stats')).toHaveCount(0)
    expect(errors).toEqual([])
  })

  test.describe('at phone width', () => {
    test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

    test('an opened outdated copy wraps its path and line instead of widening the page', async ({
      page,
      human,
      project,
    }) => {
      const { dir } = await driftedCheckout(human)
      await ok(human.post('/api/repos', { data: { projectId: project.id, repoPath: dir, name: 'drifted' } }))
      await drifted(human, emptyHome())
      const sideways = () =>
        page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)
      for (const tracking of ['global', 'repo'] as const) {
        await track(human, tracking)
        {
          const at = '/agents?shell=powershell'
          await page.goto(at)
          await command(page)
          await expect(page.getByRole('tablist', { name: 'Track' })).toBeVisible()
          const copy =
            tracking === 'global'
              ? page
                  .getByRole('region', { name: 'On this machine' })
                  .getByRole('listitem', { name: '~/.claude on this machine' })
              : page
                  .getByRole('region', { name: 'In your repos' })
                  .getByRole('listitem', { name: `drifted in ${project.name}` })
          await copy.getByRole('button', { name: /files differ or are missing$/ }).click()
          await expect(copy.getByText(/^\$t = Join-Path/)).toBeVisible()
          expect(await sideways(), `${tracking} ${at}`).toBe(false)
        }
      }
    })

    test("a stale file's diff fits the phone: long lines scroll inside the diff, never the page", async ({
      page,
      human,
      project,
    }) => {
      const { dir } = await driftedCheckout(human)
      await ok(human.post('/api/repos', { data: { projectId: project.id, repoPath: dir, name: 'drifted' } }))
      await drifted(human, emptyHome())
      const sideways = () =>
        page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)
      const within = async (what: Locator, name: string) => {
        const box = (await what.boundingBox())!
        expect(box.x, name).toBeGreaterThanOrEqual(0)
        expect(box.x + box.width, name).toBeLessThanOrEqual(390)
      }
      for (const tracking of ['global', 'repo'] as const) {
        await track(human, tracking)
        await page.goto('/agents?shell=bash')
        await command(page)
        const copy =
          tracking === 'global'
            ? page.getByRole('listitem', { name: '~/.claude on this machine' })
            : page.getByRole('listitem', { name: `drifted in ${project.name}` })
        await copy.getByRole('button', { name: /files differ or are missing$/ }).click()
        for (const file of ['agents/todo-review-ticket.md', 'skills/feature-review/SKILL.md']) {
          const name = `${tracking} ${file}`
          await fileButton(copy, file).click()
          const dialog = page.getByRole('dialog')
          const changes = dialog.getByRole('region', { name: 'Changes' })
          await expect(changes.locator('[data-line="hunk"]')).toHaveCount(1)
          await expect(dialog).toHaveCSS('opacity', '1')
          expect(await sideways(), name).toBe(false)
          await within(dialog, name)
          await within(changes, name)
          if (file.startsWith('agents/')) {
            // The agent's long lines are wider than the phone: its diff scrolls sideways, on its own.
            expect(await changes.evaluate((el) => el.scrollWidth > el.clientWidth), name).toBe(true)
            await scrollsInside(page)
          }
          await dialog.getByRole('button', { name: 'Close' }).click()
          await expect(dialog).toHaveCount(0)
        }
      }
    })
  })
})

test('the setup mode is Automatic by default, Command shows the lines, and the choice is remembered', async ({
  page,
}) => {
  const mode = page.getByRole('switch', { name: MODE })
  await page.goto('/agents?shell=bash')
  await expect(page.getByRole('heading', { name: 'Connect an agent' })).toBeVisible()
  await expect(mode).toHaveAttribute('aria-checked', 'false')
  await expect(page.getByRole('button', { name: 'Connect', exact: true })).toBeVisible()
  await expect(page.getByText(/^claude mcp add /)).toHaveCount(0)
  await expect(page.getByText(/^mkdir -p|^\$t = Join-Path/)).toHaveCount(0)

  await mode.click()
  await expect(mode).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByText(/^claude mcp add /)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Connect', exact: true })).toHaveCount(0)
  await expect(page.locator('#review-skills').getByRole('tab', { name: 'PowerShell' }).first()).toBeVisible()

  await page.reload()
  await expect(mode).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByText(/^claude mcp add /)).toBeVisible()
  await page.goto('/agents?shell=bash')
  await expect(page.getByRole('switch', { name: MODE })).toHaveAttribute('aria-checked', 'true')
})

test('Automatic installs the board skill, the session skill and the review skills with one button, listing every file', async ({
  page,
}) => {
  await page.goto('/agents?shell=bash')
  const install = page.getByRole('button', { name: /^(Install|Update) skill$/ })
  await install.click()
  const result = page.getByRole('status', { name: 'Installed the skills' })
  await expect(result).toBeVisible()
  const files = result.getByRole('list', { name: 'Installed files' }).getByRole('listitem')
  await expect(files.nth(0)).toContainText('/skills/board/SKILL.md')
  await expect(files.nth(1)).toContainText('/skills/session/SKILL.md')
  await expect(files.filter({ hasText: '/skills/feature-review/SKILL.md' })).toHaveCount(1)
  await expect(install).toContainText('Update skill')
})

test('Connect registers the board MCP server with Claude Code through the claude CLI, with nothing to copy', async ({
  page,
}) => {
  const { fakeClaudeMcpLog, baseURL } = e2eEnv()
  fs.rmSync(fakeClaudeMcpLog, { force: true })
  await page.goto('/agents?shell=bash')
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect(page.getByRole('status', { name: 'Connected the MCP server' })).toBeVisible()
  await expect(page.getByText(/^claude mcp add /)).toHaveCount(0)

  const runs = fs
    .readFileSync(fakeClaudeMcpLog, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => (JSON.parse(line) as { argv: string[] }).argv)
  // The page reads the state too (one `mcp get` per read, before and after Connect): the Connect is the last
  // `mcp add`, with the `mcp get` that checked for an entry just before it.
  const added = runs.map((argv) => argv[1]).lastIndexOf('add')
  expect(runs[added - 1].slice(0, 3)).toEqual(['mcp', 'get', 'board'])
  expect(runs[added]).toEqual([
    'mcp',
    'add',
    '--transport',
    'http',
    '--scope',
    'user',
    'board',
    `${baseURL}/api/mcp`,
    '--header',
    expect.stringMatching(/^Authorization: Bearer .+/),
  ])
})

test('Automatic sets each CLI up on this machine with nothing to copy: its MCP server and its skills, and the page says where', async ({
  page,
  human,
}) => {
  const { boardUrl } = await ok<{ boardUrl: string }>(human.get('/api/agent-setup'))
  const { home, opencodeConfigDir } = e2eEnv()
  const configs = {
    codex: path.join(home, '.codex', 'config.toml'),
    opencode: path.join(opencodeConfigDir, 'opencode.json'),
  } as const
  // Nothing of the board is set up for Codex or OpenCode yet.
  for (const file of Object.values(configs)) expect(fs.existsSync(file)).toBe(false)
  // Where each CLI keeps the board's board skill, under the run's home.
  const boardSkill = {
    claude: path.join(home, '.claude', 'skills', 'board', 'SKILL.md'),
    codex: path.join(home, '.agents', 'skills', 'board', 'SKILL.md'),
    opencode: path.join(home, '.config', 'opencode', 'skills', 'board', 'SKILL.md'),
  } as const

  await page.goto('/agents?shell=bash')
  await expect(page.getByRole('heading', { name: 'Connect an agent' })).toBeVisible()
  for (const client of AGENT_CLIENTS) {
    const label = AGENTS[client].label
    await page.getByRole('tab', { name: label }).click()
    // Automatic: no line to copy for this CLI, and its state read on the page before anything is pressed.
    await expect(page.getByText(/^(claude mcp add|mkdir -p|\[mcp_servers\.board\])/)).toHaveCount(0)
    await expect(
      page.getByText('Not connected yet. Press Connect to set it up on this machine.'),
    ).toBeVisible()

    await page.getByRole('button', { name: 'Connect', exact: true }).click()
    const connected = page.getByRole('status', { name: 'Connected the MCP server' })
    await expect(connected).toContainText(`Connected: ${label} on this machine has the board's MCP server`)
    await expect(connected).toContainText(`Start a new ${label} session to load it.`)
    if (client !== 'claude') {
      // The file the entry went into is named, and it holds the board's entry with a token of its own.
      await expect(connected).toContainText(configs[client])
      const text = fs.readFileSync(configs[client], 'utf8')
      expect(text).toContain(boardUrl + '/api/mcp')
      expect(text).toMatch(/Bearer [A-Za-z0-9_-]{20,}/)
      expect(await page.locator('main').textContent()).not.toMatch(/Bearer [A-Za-z0-9_-]{20,}/)
    }

    // One card installs the board skill, the session skill and the review skills, and lists each file.
    const install = page.getByRole('button', { name: /^(Install|Update) skill$/ })
    await install.click()
    const result = page.getByRole('status', { name: 'Installed the skills' })
    await expect(result).toBeVisible()
    const files = result.getByRole('list', { name: 'Installed files' }).getByRole('listitem')
    await expect(files.filter({ hasText: boardSkill[client] })).toHaveCount(1)
    await expect(
      files.filter({
        hasText: path.join(path.dirname(path.dirname(boardSkill[client])), 'session', 'SKILL.md'),
      }),
    ).toHaveCount(1)
    if (client === 'codex')
      await expect(
        files.filter({ hasText: path.join(home, '.agents', 'skills', 'feature-review', 'SKILL.md') }),
      ).toHaveCount(1)
    await expect(page.getByRole('button', { name: 'Update skill' })).toBeVisible()

    // A reload reads the state again: Codex and OpenCode show their file, and the skill is Update.
    await page.reload()
    await page.getByRole('tab', { name: label }).click()
    await expect(page.getByRole('button', { name: 'Update skill' })).toBeVisible()
    if (client !== 'claude') await expect(page.getByText(configs[client]).first()).toBeVisible()
    if (client === 'opencode') {
      // Its multilevel delegation is off until the page turns it on: one press, no file to edit.
      await expect(
        page.getByText('Multilevel delegation is off: subagents cannot launch subagents'),
      ).toBeVisible()
      await page.getByRole('button', { name: 'Turn on', exact: true }).click()
      await expect(page.getByText(/^Multilevel delegation on/)).toBeVisible()
      expect(JSON.parse(fs.readFileSync(configs.opencode, 'utf8')).experimental.subagent_depth).toBe(2)
    }
  }

  // Command mode keeps a copy line for every CLI, as before.
  await command(page)
  for (const client of AGENT_CLIENTS) {
    await page.getByRole('tab', { name: AGENTS[client].label }).click()
    await expect(page.getByText(mcpSetup(client, boardUrl, '').text, { exact: true })).toBeVisible()
  }
})

test('a failed status read says so in the Automatic step, with an alert, and does not stay on checking', async ({
  page,
}) => {
  await page.route('**/api/agent-setup/status**', (route) =>
    route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"status unavailable"}' }),
  )
  await page.goto('/agents?shell=bash')
  await expect(page.getByRole('alert').filter({ hasText: 'status unavailable' })).toBeVisible()
  await expect(page.getByText(/Checking Claude Code/)).toHaveCount(0)
})

test('the mode switch waits while a Connect request is pending, so its answer lands on the button that asked', async ({
  page,
}) => {
  await page.route('**/api/agent-setup/mcp/connect', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500))
    await route.continue()
  })
  await page.goto('/agents?shell=bash')
  const mode = page.getByRole('switch', { name: MODE })
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect(mode).toBeDisabled()
  await expect(page.getByRole('status', { name: 'Connected the MCP server' })).toBeVisible({
    timeout: 30_000,
  })
  await expect(mode).toBeEnabled()
})

test('the mode switch waits while a review skills install is pending, so its answer lands on the button that asked', async ({
  page,
}) => {
  await page.route('**/api/agent-setup/skill/install', async (route) => {
    if (route.request().postDataJSON()?.kind !== 'review-skills') return route.fallback()
    await new Promise((resolve) => setTimeout(resolve, 1500))
    return route.fulfill({ json: { at: new Date().toISOString(), files: [] } })
  })
  await page.goto('/agents?shell=bash')
  await command(page)
  const mode = page.getByRole('switch', { name: MODE })
  await page
    .locator('section#review-skills')
    .getByRole('button', { name: /^(Install|Update) skill$/ })
    .click()
  await expect(mode).toBeDisabled()
  await expect(page.getByRole('status', { name: 'Installed the review skills' })).toBeVisible({
    timeout: 30_000,
  })
  await expect(mode).toBeEnabled()
})

test('the mode switch stays held while a second install is pending, after the first one answers', async ({
  page,
}) => {
  // Each install's request is held until the test releases it, so the two can be pending together.
  type Kind = 'skill' | 'review-skills'
  const released = {} as Record<Kind, () => void>
  const held = {} as Record<Kind, Promise<void>>
  for (const kind of ['skill', 'review-skills'] as const) {
    held[kind] = new Promise<void>((resolve) => (released[kind] = resolve))
  }
  await page.route('**/api/agent-setup/skill/install', async (route) => {
    const kind = route.request().postDataJSON()?.kind as Kind | undefined
    if (kind !== 'skill' && kind !== 'review-skills') return route.fallback()
    await held[kind]
    return route.fulfill({ json: { at: new Date().toISOString(), files: [] } })
  })
  await page.goto('/agents?shell=bash')
  await command(page)
  const mode = page.getByRole('switch', { name: MODE })
  const board = page
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: '2. Install the skill' }) })
  await board.getByRole('button', { name: /^(Install|Update) skill$/ }).click()
  await page
    .locator('section#review-skills')
    .getByRole('button', { name: /^(Install|Update) skill$/ })
    .click()
  await expect(mode).toBeDisabled()
  // The board skill answers first: the review skills install is still pending, so the switch stays held.
  released.skill!()
  await expect(page.getByRole('status', { name: 'Installed the board skill' })).toBeVisible({
    timeout: 30_000,
  })
  await expect(mode).toBeDisabled()
  released['review-skills']!()
  await expect(page.getByRole('status', { name: 'Installed the review skills' })).toBeVisible({
    timeout: 30_000,
  })
  await expect(mode).toBeEnabled()
})

test('the CLI picker waits while an Automatic install is pending, so its answer lands on the CLI that asked', async ({
  page,
}) => {
  await page.route('**/api/agent-setup/skill/install', async (route) => {
    if (route.request().postDataJSON()?.kind !== 'all') return route.fallback()
    await new Promise((resolve) => setTimeout(resolve, 1500))
    return route.fulfill({ json: { at: new Date().toISOString(), files: [] } })
  })
  await page.goto('/agents?shell=bash')
  const claude = page.getByRole('tab', { name: 'Claude Code' })
  const codex = page.getByRole('tab', { name: 'Codex' })
  await expect(claude).toHaveAttribute('aria-selected', 'true')
  // Update skill when an earlier test in this run left the copy in place.
  await page.getByRole('button', { name: /^(Install|Update) skill$/ }).click()
  await expect(codex).toBeDisabled()
  await expect(page.getByRole('status', { name: 'Installed the skills' })).toBeVisible({ timeout: 30_000 })
  await expect(claude).toHaveAttribute('aria-selected', 'true')
  await expect(codex).toBeEnabled()
})
