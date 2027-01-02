import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import type { APIRequestContext, Locator, Page } from '@playwright/test'

import { AGENT, e2eEnv } from './env'
import { expect, expectTooltip, ok, test } from './fixtures'
import type { Api } from './fixtures'

/** A command that records its standard input and environment in a file under `dir`, then exits 0. */
function recorder(dir: string) {
  const script = path.join(dir, 'record.mjs')
  const out = path.join(dir, 'ran.jsonl')
  fs.writeFileSync(
    script,
    [
      "import fs from 'node:fs'",
      "let input = ''",
      "process.stdin.setEncoding('utf8')",
      "process.stdin.on('data', (c) => (input += c))",
      "process.stdin.on('end', () => {",
      '  const e = process.env',
      '  fs.appendFileSync(process.argv[2], JSON.stringify({',
      '    input, ticket: e.BOARD_TICKET_ID, project: e.BOARD_PROJECT_ID, agent: e.BOARD_AGENT_NAME,',
      "    file: e.BOARD_RESUME_PROMPT_FILE, fileText: fs.readFileSync(e.BOARD_RESUME_PROMPT_FILE, 'utf8'),",
      "  }) + '\\n')",
      "  console.log('resume recorded')",
      '})',
    ].join('\n'),
  )
  const runs = () =>
    fs.existsSync(out)
      ? fs
          .readFileSync(out, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((l) => JSON.parse(l) as Record<string, string>)
      : []
  return { command: `"${process.execPath}" "${script}" "${out}"`, runs }
}

const dirs: string[] = []
/** A throwaway folder, removed when the test ends, passed or failed. */
const tempDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-resume-'))
  dirs.push(dir)
  return dir
}

test.afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

/**
 * A ticket held by the agent that asked a decision: the answer on its card is what resumes it. `beforeCard` runs
 * before the card is posted (the board reads the agent's session when the card is posted).
 */
async function askedTicket(
  api: Api,
  human: APIRequestContext,
  agent: APIRequestContext,
  beforeCard?: (ticketId: number) => Promise<void>,
) {
  const t = await api.ticket({ title: 'Pick a storage', status: 'in_progress' })
  await ok(human.patch(`/api/tickets/${t.id}`, { data: { assignee: AGENT } }))
  await beforeCard?.(t.id)
  await ok(
    agent.post(`/api/tickets/${t.id}/decisions`, {
      data: {
        body: 'Where should uploads live?',
        options: [{ label: 'Local disk' }, { label: 'MinIO', recommended: true }],
      },
    }),
  )
  return t
}

async function decide(page: Page) {
  const card = page.getByRole('group', { name: 'Decision' })
  await card.getByRole('radio', { name: /MinIO/ }).click()
  await card.getByRole('button', { name: 'Decide' }).click()
  await expect(card).toContainText('decided by enrique')
}

const resumeCard = (page: Page) => page.getByRole('region', { name: 'Resume' })
/** The icon beside its heading. */
const about = (card: Locator) => card.getByRole('button', { name: 'About Resume', exact: true })

test('the Resume settings offer the presets, and a custom command and timeout persist', async ({
  page,
  project,
}) => {
  await page.goto(`/settings?tab=project&project=${project.id}`)
  const section = page.getByRole('region', { name: 'Resume' })
  const command = section.getByLabel('Resume command', { exact: true })
  const timeout = section.getByLabel('Stop it after (minutes)')
  const save = section.getByRole('button', { name: 'Save', exact: true })

  await expect(command).toHaveValue('')
  await expect(timeout).toHaveValue('240')
  await expect(section).toContainText('Resuming is off.')
  await expect(save).toBeDisabled()

  const presets = section.getByRole('group', { name: 'Presets' })
  for (const name of ['Claude Code', 'Codex', 'OpenCode'])
    await expect(presets.getByRole('button', { name })).toBeVisible()
  await presets.getByRole('button', { name: /^Codex/ }).click()
  await expect(command).toHaveValue('codex exec')
  await presets.getByRole('button', { name: /^Claude Code/ }).click()
  await expect(command).toHaveValue('claude -p')
  await expect(section).toContainText('Unsaved changes.')

  await command.fill('my-agent --resume')
  await timeout.fill('15')
  await save.click()
  await expect(section).not.toContainText('Unsaved changes.')
  await expect(save).toBeDisabled()
  expect(
    await ok<{ resumeCommand: string; resumeTimeoutMinutes: number }>(
      page.request.get(`/api/projects/${project.id}`),
    ),
  ).toMatchObject({
    resumeCommand: 'my-agent --resume',
    resumeTimeoutMinutes: 15,
  })

  await page.reload()
  await expect(command).toHaveValue('my-agent --resume')
  await expect(timeout).toHaveValue('15')

  // A timeout out of range cannot be saved.
  await timeout.fill('0')
  await expect(save).toBeDisabled()
})

test("the human's answer runs the resume command once, and the ticket's Resume card shows the run", async ({
  page,
  api,
  human,
  agent,
  project,
}) => {
  const dir = tempDir()
  const rec = recorder(dir)
  await ok(human.patch(`/api/projects/${project.id}`, { data: { resumeCommand: rec.command } }))
  const t = await askedTicket(api, human, agent)

  await page.goto(`/projects/${project.id}/features/${t.id}`)
  await decide(page)

  const card = resumeCard(page)
  await expect(card).toContainText('Finished')
  // What it ran is behind the heading's icon, after what the card is for; the log of a run that ended well is folded.
  await expectTooltip(about(card), 'The board can start the agent again once you answer.\nnode')
  await expect(card.getByLabel('Log')).toBeHidden()
  await card.getByText('Log', { exact: true }).click()
  await expect(card.getByLabel('Log')).toBeVisible()
  await expect(card.getByLabel('Log')).toContainText('resume recorded')
  await expect(card.getByRole('button', { name: 'Resume', exact: true })).toBeEnabled()

  const runs = rec.runs()
  expect(runs).toHaveLength(1)
  expect(runs[0]).toMatchObject({ ticket: String(t.id), project: String(project.id), agent: AGENT })
  expect(runs[0]!.input).toContain('Where should uploads live?')
  expect(runs[0]!.input).toContain('MinIO')
  expect(runs[0]!.fileText).toBe(runs[0]!.input)

  // The reply under the card says the board continued the work.
  const post = (await api.getTicket(t.id)).updates.find((u) => u.decision)!
  const replies = await ok<{ author: string; body: string }[]>(
    human.get(`/api/comments?parentType=update&parentId=${post.id}`),
  )
  expect(replies.filter((r) => r.author === 'board')).toEqual([
    expect.objectContaining({
      author: 'board',
      body: expect.stringMatching(/^Continuing: the board started node/),
    }),
  ])
  await page.reload()
  await expect(resumeCard(page)).toContainText('Finished')
  expect(rec.runs()).toHaveLength(1)
})

test('a resume that fails shows Failed on the ticket, with Retry starting a new run', async ({
  page,
  api,
  human,
  agent,
  project,
}) => {
  await ok(
    human.patch(`/api/projects/${project.id}`, {
      data: {
        resumeCommand: `"${process.execPath}" -e "for(let i=0;i<25;i++)console.log('line '+i);console.log('about to fail');process.exit(1)"`,
      },
    }),
  )
  const t = await askedTicket(api, human, agent)

  await page.goto(`/projects/${project.id}/features/${t.id}`)
  await decide(page)

  const card = resumeCard(page)
  await expect(card).toContainText('Failed')
  // Its log is open: it says why, and its last line is in sight.
  await expect(card.getByLabel('Log')).toBeVisible()
  await expect(card.getByLabel('Log')).toContainText('about to fail')
  await expect
    .poll(() =>
      card
        .getByLabel('Log')
        .evaluate(
          (el) => el.scrollHeight > el.clientHeight && el.scrollHeight - el.scrollTop - el.clientHeight < 2,
        ),
    )
    .toBe(true)
  await expect.poll(async () => (await api.getTicket(t.id)).status).toBe('blocked')
  const retry = card.getByRole('button', { name: 'Retry' })
  await expect(retry).toBeVisible()

  // Retry runs the command again (it fails again here): a new row, and the one before it is kept.
  const before = await ok<{ current: { id: number } }>(human.get(`/api/tickets/${t.id}/resume`))
  await retry.click()
  await expect
    .poll(
      async () =>
        (await ok<{ current: { id: number } }>(human.get(`/api/tickets/${t.id}/resume`))).current.id,
    )
    .toBeGreaterThan(before.current.id)
  await expect(card).toContainText('Failed')
})

test('a command that is not on the machine fails the resume without a crash', async ({
  page,
  api,
  human,
  agent,
  project,
}) => {
  await ok(
    human.patch(`/api/projects/${project.id}`, { data: { resumeCommand: 'no-such-agent-binary-e2e' } }),
  )
  const t = await askedTicket(api, human, agent)
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  await decide(page)
  await expect(resumeCard(page)).toContainText('Failed')
  await expect(resumeCard(page).getByRole('button', { name: 'Retry' })).toBeVisible()
  await expect.poll(async () => (await api.getTicket(t.id)).status).toBe('blocked')
})

test('with no resume command, the ticket says resuming is off and runs nothing', async ({
  page,
  api,
  human,
  agent,
  project,
}) => {
  const t = await askedTicket(api, human, agent)
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  // Nothing was ever tried and resuming is off: no Resume card yet.
  await expect(page.getByRole('group', { name: 'Decision' })).toBeVisible()
  await expect(resumeCard(page)).toHaveCount(0)

  await decide(page)
  const card = resumeCard(page)
  await expect(card).toContainText('Not started')
  await expect(card).toContainText('Off in this project')
  await expectTooltip(about(card), 'The board can start the agent again once you answer.')
  await expect(card.getByRole('link', { name: 'turn it on' })).toHaveAttribute(
    'href',
    /\/settings\?.*#resume$/,
  )
  // Nothing to press but the icon that explains it.
  await expect(card.getByRole('button')).toHaveCount(1)
  expect((await api.getTicket(t.id)).status).toBe('in_progress')
  // Silent: the board adds no words under the card.
  await expect(page.getByText(/The board did not resume the work/)).toHaveCount(0)
})

test("an answer resumes the stored Claude session: the stand-in claude gets --resume with the record's id", async ({
  page,
  api,
  human,
  agent,
  project,
}) => {
  test.skip(process.platform === 'win32', 'the stand-in claude is a POSIX script (playwright.config.ts)')
  const { home, claudeStubLog } = e2eEnv()
  await ok(human.put(`/api/projects/${project.id}/resume-template`, { data: { template: 'claude-code' } }))
  // The ticket's own worktree: the folder the run starts in, registered as the ticket's workspace.
  const worktree = tempDir()
  // The CLI's record of the agent's session for that folder, written before the question is posted: its name is the
  // id, and its first line says the same. The board saves the id from it when the card is posted.
  const sessionId = randomUUID()
  const t = await askedTicket(api, human, agent, async (ticketId) => {
    await ok(human.post(`/api/tickets/${ticketId}/workspaces`, { data: { name: 'wt', path: worktree } }))
    const recordDir = path.join(home, '.claude', 'projects', worktree.replace(/[^A-Za-z0-9]/g, '-'))
    fs.mkdirSync(recordDir, { recursive: true })
    fs.writeFileSync(
      path.join(recordDir, `${sessionId}.jsonl`),
      `${JSON.stringify({ type: 'user', sessionId })}\n`,
    )
  })

  await page.goto(`/projects/${project.id}/features/${t.id}`)
  await decide(page)

  const stubLog = () => (fs.existsSync(claudeStubLog) ? fs.readFileSync(claudeStubLog, 'utf8') : '')
  // The resume form of the claude-code template, with the record's id, and the answer on its standard input.
  await expect
    .poll(stubLog)
    .toContain(`ARGV [-p] [--resume] [${sessionId}] [--permission-mode] [bypassPermissions]`)
  expect(stubLog()).toContain('MinIO')
  const resumed = await ok<{ current: { session: string; reason: string } }>(
    human.get(`/api/tickets/${t.id}/resume`),
  )
  expect(resumed.current).toMatchObject({ session: sessionId, reason: `resumed session ${sessionId}` })
})

test('Resume is off while nobody holds the ticket, and an archived ticket has no such button', async ({
  page,
  api,
  human,
  project,
}) => {
  await ok(
    human.patch(`/api/projects/${project.id}`, {
      data: { resumeCommand: `"${process.execPath}" -e "process.exit(0)"` },
    }),
  )
  const t = await api.ticket({ title: 'Nobody has it' })
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const button = resumeCard(page).getByRole('button', { name: 'Resume', exact: true })
  await expect(button).toBeDisabled()
  await button.locator('xpath=..').hover()
  await expect(page.getByText('No assignee yet: there is no agent to start again')).toBeVisible()

  await ok(human.patch(`/api/tickets/${t.id}`, { data: { assignee: 'claude' } }))
  await page.reload()
  await expect(button).toBeEnabled()

  await ok(human.patch(`/api/tickets/${t.id}`, { data: { status: 'done' } }))
  await ok(human.post(`/api/tickets/${t.id}/archive`, { data: {} }))
  await page.reload()
  await expect(page.getByRole('button', { name: 'Restore' })).toBeVisible()
  await expect(resumeCard(page)).toHaveCount(0)
})
