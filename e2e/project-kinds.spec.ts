import fs from 'node:fs'
import path from 'node:path'

import type { APIRequestContext } from '@playwright/test'

import type { Project } from '#/lib/api'

import { e2eEnv } from './env'
import { expect, expectTooltip, ok, test } from './fixtures'

/** A project of the given kinds, with no repo of its own. */
async function createProject(human: APIRequestContext, name: string, kinds?: string[]) {
  return ok<{ id: number; kinds: string[]; defaultPhases: string[] }>(
    human.post('/api/projects', { data: kinds ? { name, kinds } : { name } }),
  )
}

test('a new project is software unless its kinds say otherwise', async ({ human }) => {
  const plain = await createProject(human, 'plain')
  expect(plain.kinds).toEqual(['software'])
  expect(plain.defaultPhases).toEqual([
    'Implementation',
    'Pushed',
    'PR',
    'CI',
    'Preview',
    'Summary',
    'Merged',
  ])
})

test('a project with no software kind starts its tickets with the non-software phases', async ({ human }) => {
  const music = await createProject(human, 'music', ['music', 'art'])
  expect(music.kinds).toEqual(['music', 'art'])
  expect(music.defaultPhases).toEqual(['Implementation', 'Summary'])
})

test('kinds are refused when empty or unknown, and an agent cannot change them', async ({ human, agent }) => {
  const res = await human.post('/api/projects', { data: { name: 'bad', kinds: [] } })
  expect(res.status()).toBe(400)
  const game = await human.post('/api/projects', { data: { name: 'bad', kinds: ['game'] } })
  expect(game.status()).toBe(400)
  const music = await createProject(human, 'changed by agent')
  const denied = await agent.patch(`/api/projects/${music.id}`, { data: { kinds: ['music'] } })
  expect(denied.status()).toBe(403)
})

test('the human changes a project to software and keeps the built-in phases', async ({ human }) => {
  const music = await createProject(human, 'switch', ['music'])
  const row = await ok<{ kinds: string[]; defaultPhases: string[] }>(
    human.patch(`/api/projects/${music.id}`, { data: { kinds: ['music', 'software'] } }),
  )
  // Kept in the order the kinds are listed in (software first).
  expect(row.kinds).toEqual(['software', 'music'])
  expect(row.defaultPhases).toContain('PR')
})

test('a project with no software kind hides its git pages in the menu, and its settings show its kinds', async ({
  page,
  human,
}) => {
  const music = await createProject(human, 'Studio', ['music'])
  await page.goto(`/projects/${music.id}`)
  const nav = page.getByRole('navigation')
  await expect(nav.getByRole('link', { name: 'Overview' })).toBeVisible()
  await expect(nav.getByRole('link', { name: 'PR queue' })).toHaveCount(0)
  await expect(nav.getByRole('link', { name: 'Previews' })).toHaveCount(0)
  // The Workflow page is every kind's, so a project with no software kind has it too.
  await expect(nav.getByRole('link', { name: 'Workflow' })).toBeVisible()
  await expect(nav.getByRole('link', { name: 'Cleanup' })).toHaveCount(0)
  await expect(nav.getByRole('link', { name: 'Repositories' })).toHaveCount(0)

  await page.goto(`/projects/${music.id}/settings`)
  await expect(page.getByRole('checkbox', { name: 'Music' })).toBeChecked()
  await expect(page.getByRole('checkbox', { name: 'Software' })).not.toBeChecked()
})

test('a project with no software kind is not told of branches, repositories or pushes', async ({
  page,
  human,
}) => {
  const music = await createProject(human, `Studio ${Date.now()}`, ['music'])
  const t = await ok<{ id: number }>(
    human.post(`/api/projects/${music.id}/tickets`, { data: { title: 'Master the third track' } }),
  )
  await page.goto(`/projects/${music.id}/daily`)
  await expect(page.getByRole('region', { name: 'Report', exact: true })).toBeVisible()
  await expect(page.getByText('Nothing pushed today')).toHaveCount(0)

  await page.goto(`/projects/${music.id}/features/${t.id}`)
  await expect(page.getByText('each lane gets its own assignee, tasks and updates.')).toBeVisible()

  await page.goto(`/projects/${music.id}/instructions`)
  await page.locator('aside nav').getByRole('link', { name: 'Folders', exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/projects/${music.id}/folders$`))

  // The search offers the pages the project has, its folders among them, and no page or setting it has not.
  await page.getByRole('button', { name: 'Search the board' }).click()
  const box = page.getByRole('combobox', { name: 'Search the board' })
  const offered = page.getByRole('option')
  for (const [typed, not] of [
    ['pr queue', 'PR queue'],
    ['previews', /^Previews$/],
    ['repositories', 'Repositories'],
    ['cleanup', 'Cleanup'],
    ['runs', /^Runs$/],
  ] as const) {
    await box.fill(typed)
    await expect(offered.filter({ hasText: not })).toHaveCount(0)
  }
  await box.fill('folders')
  await expect(offered.first()).toHaveText('Folders')
})

test('a software project keeps its git pages in the menu', async ({ page, project }) => {
  await page.goto(`/projects/${project.id}`)
  const nav = page.getByRole('navigation')
  await expect(nav.getByRole('link', { name: 'PR queue' })).toBeVisible()
  await expect(nav.getByRole('link', { name: 'Previews' })).toBeVisible()
})

test('a ticket of a project with no software kind shows no git panels, and software brings them back', async ({
  page,
  human,
}) => {
  const music = await createProject(human, `Mixing ${Date.now()}`, ['music'])
  const t = await ok<{ id: number }>(
    human.post(`/api/projects/${music.id}/tickets`, { data: { title: 'Mix the intro' } }),
  )
  // A worktree on it: the Workspaces card shows only once there is one, whatever the kind.
  await ok(human.post(`/api/tickets/${t.id}/workspaces`, { data: { name: 'intro' } }))
  await page.goto(`/projects/${music.id}/features/${t.id}`)
  const details = page.getByRole('region', { name: 'Details' })
  await expect(details).toBeVisible()
  await expect(details.getByText('Base branch', { exact: true })).toHaveCount(0)
  await expect(details.getByText('Needs', { exact: true })).toHaveCount(0)
  await expect(page.getByRole('region', { name: /^Branch in / })).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Workspaces', exact: true })).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Runs' })).toHaveCount(0)

  // A ticket with no branch, no PR and no worktree, made while the project needs no repo.
  const fresh = await ok<{ id: number }>(
    human.post(`/api/projects/${music.id}/tickets`, { data: { title: 'Mix the outro' } }),
  )

  // Software added: the git panels come back on the same ticket.
  await ok(human.patch(`/api/projects/${music.id}`, { data: { kinds: ['music', 'software'] } }))
  await page.reload()
  await expect(details.getByText('Base branch', { exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Workspaces', exact: true })).toBeVisible()

  // The other has no card that says what it does not have: its fields do.
  await page.goto(`/projects/${music.id}/features/${fresh.id}`)
  await expect(details.getByText('Branch', { exact: true })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Branch', exact: true })).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Workspaces', exact: true })).toHaveCount(0)
})

test('a project with no software kind has a plain work folder under the data folder; software has none', async ({
  human,
}) => {
  const music = await createProject(human, `Folder ${Date.now()}`, ['music'])
  const row = await ok<{ workFolder: string | null }>(human.get(`/api/projects/${music.id}`))
  expect(row.workFolder).toBe(path.join(e2eEnv().dataDir, 'projects', String(music.id)))
  expect(fs.statSync(row.workFolder!).isDirectory()).toBe(true)
  expect(fs.existsSync(path.join(row.workFolder!, '.git'))).toBe(false)

  const software = await createProject(human, 'Folder software')
  const soft = await ok<{ workFolder: string | null }>(human.get(`/api/projects/${software.id}`))
  expect(soft.workFolder).toBeNull()
})

test('the human approves a ticket of a project with no software kind, and taking it back reopens it', async ({
  human,
}) => {
  const music = await createProject(human, `Hand-off ${Date.now()}`, ['music'])
  const t = await ok<{ id: number; complexity: string }>(
    human.post(`/api/projects/${music.id}/tickets`, { data: { title: 'Record the take' } }),
  )
  // No repo, so no review rounds: low, the builder checks its own work.
  expect(t.complexity).toBe('low')
  await ok(human.patch(`/api/tickets/${t.id}`, { data: { status: 'review' } }))

  await ok(human.put(`/api/tickets/${t.id}/approval`, { data: { verdict: 'approved' } }))
  const approved = await ok<{ stage: { kind: string } }>(human.get(`/api/tickets/${t.id}`))
  expect(approved.stage.kind).toBe('done')

  await ok(human.put(`/api/tickets/${t.id}/approval`, { data: { verdict: null } }))
  const back = await ok<{ stage: { kind: string } }>(human.get(`/api/tickets/${t.id}`))
  expect(back.stage.kind).toBe('review')
})

test('a project with no software kind has a maker, not the review cycle, on its Team page', async ({
  page,
  human,
}) => {
  const music = await createProject(human, `Team ${Date.now()}`, ['music'])
  await page.goto(`/projects/${music.id}/agents`)
  const defaults = page.getByRole('region', { name: 'Default agents' })
  await expectTooltip(
    defaults.getByRole('button', { name: 'About Default agents' }),
    new RegExp(
      `^The maker makes the work's files.* connects to /api/mcp\\?project=${music.id} on the board's address`,
    ),
  )
  await expect(defaults).not.toContainText('spec')
  await expect(defaults.getByRole('button', { name: 'Add the default agents' })).toBeVisible()
  await defaults.getByRole('button', { name: 'Add the default agents' }).click()
  await expect(page.getByText('Added maker')).toBeVisible()
})

test('approval closes a hand-off only from its review stage, and needs still hold it', async ({ human }) => {
  const music = await createProject(human, `Gate ${Date.now()}`, ['music'])
  const open = await ok<{ id: number }>(
    human.post(`/api/projects/${music.id}/tickets`, { data: { title: 'Not started' } }),
  )
  // Approved before any work: the call is recorded, the ticket does not close.
  await ok(human.put(`/api/tickets/${open.id}/approval`, { data: { verdict: 'approved' } }))
  expect((await ok<{ stage: { kind: string } }>(human.get(`/api/tickets/${open.id}`))).stage.kind).not.toBe(
    'done',
  )
  await ok(human.put(`/api/tickets/${open.id}/approval`, { data: { verdict: null } }))

  const base = await ok<{ id: number }>(
    human.post(`/api/projects/${music.id}/tickets`, { data: { title: 'Base' } }),
  )
  const held = await ok<{ id: number }>(
    human.post(`/api/projects/${music.id}/tickets`, { data: { title: 'Held', status: 'review' } }),
  )
  await ok(human.patch(`/api/tickets/${held.id}`, { data: { needs: [base.id] } }))
  // The same refusal a move to done gets: the need is not done.
  const refused = await human.put(`/api/tickets/${held.id}/approval`, { data: { verdict: 'approved' } })
  expect(refused.status()).toBe(409)
  expect((await ok<{ stage: { kind: string } }>(human.get(`/api/tickets/${held.id}`))).stage.kind).toBe(
    'review',
  )
})

test('a second approval closes a hand-off only when its needs are done', async ({ human, agent }) => {
  const music = await createProject(human, `Second ${Date.now()}`, ['music'])
  const base = await ok<{ id: number }>(
    human.post(`/api/projects/${music.id}/tickets`, { data: { title: 'Needed first' } }),
  )
  const held = await ok<{ id: number }>(
    human.post(`/api/projects/${music.id}/tickets`, { data: { title: 'Approved too early' } }),
  )
  // Approved while still open: recorded, the ticket does not close.
  await ok(human.put(`/api/tickets/${held.id}/approval`, { data: { verdict: 'approved' } }))
  // An agent moves it to review, and the human then gives it a need that is not done.
  await ok(agent.patch(`/api/tickets/${held.id}`, { data: { status: 'review' } }))
  await ok(human.patch(`/api/tickets/${held.id}`, { data: { needs: [base.id] } }))
  // A second approval closes it the way a first one from review would: the need holds it.
  const again = await human.put(`/api/tickets/${held.id}/approval`, { data: { verdict: 'approved' } })
  expect(again.status()).toBe(409)
  expect((await ok<{ status: string }>(human.get(`/api/tickets/${held.id}`))).status).toBe('review')
})

test('an agent may repeat the done stage of a ticket already done, without closing it again', async ({
  human,
  agent,
}) => {
  const music = await createProject(human, `Repeat ${Date.now()}`, ['music'])
  const t = await ok<{ id: number }>(
    human.post(`/api/projects/${music.id}/tickets`, {
      data: { title: 'Closed by approval', status: 'review' },
    }),
  )
  await ok(human.put(`/api/tickets/${t.id}/approval`, { data: { verdict: 'approved' } }))
  const closed = await ok<{ status: string }>(human.get(`/api/tickets/${t.id}`))
  // The same stage again, with an edit: not a close, so it goes through.
  await ok(
    agent.patch(`/api/tickets/${t.id}`, { data: { title: 'Edited by the agent', status: closed.status } }),
  )
  const after = await ok<{ title: string; status: string }>(human.get(`/api/tickets/${t.id}`))
  expect(after).toMatchObject({ title: 'Edited by the agent', status: closed.status })
})

test('taking back an approval reopens a hand-off even after the project gains software', async ({
  human,
}) => {
  const music = await createProject(human, `Reopen ${Date.now()}`, ['music'])
  const t = await ok<{ id: number }>(
    human.post(`/api/projects/${music.id}/tickets`, { data: { title: 'Gained software', status: 'review' } }),
  )
  await ok(human.put(`/api/tickets/${t.id}/approval`, { data: { verdict: 'approved' } }))
  expect((await ok<{ stage: { kind: string } }>(human.get(`/api/tickets/${t.id}`))).stage.kind).toBe('done')
  await ok(human.patch(`/api/projects/${music.id}`, { data: { kinds: ['music', 'software'] } }))
  await ok(human.put(`/api/tickets/${t.id}/approval`, { data: { verdict: null } }))
  expect((await ok<{ stage: { kind: string } }>(human.get(`/api/tickets/${t.id}`))).stage.kind).toBe('review')
})

test('a ticket with no repo, and a lane under it, stay without a repo in a project with no software kind', async ({
  human,
}) => {
  const music = await createProject(human, `Repoless ${Date.now()}`, ['music'])
  // A repo the project held while it was software: it stays stored, and no ticket of the music project uses it.
  await ok(
    human.post('/api/repos', { data: { projectId: music.id, repoPath: e2eEnv().repoPath, name: 'stored' } }),
  )
  const parent = await ok<{ id: number; repoId: number | null; repos: unknown[] }>(
    human.post(`/api/projects/${music.id}/tickets`, { data: { title: 'No repo' } }),
  )
  expect(parent.repoId).toBeNull()
  // Read back: the ticket reports no repo of its own, and none of the project's stored one.
  const read = await ok<{ repoId: number | null; repos: unknown[] }>(human.get(`/api/tickets/${parent.id}`))
  expect(read.repoId).toBeNull()
  expect(read.repos).toEqual([])
  const lane = await ok<{ repoId: number | null }>(
    human.post(`/api/projects/${music.id}/tickets`, { data: { title: 'Lane', parentId: parent.id } }),
  )
  expect(lane.repoId).toBeNull()
})

test('an agent cannot close a hand-off, and approving a ticket that names a repo is only a call', async ({
  human,
  agent,
}) => {
  const music = await createProject(human, `Close ${Date.now()}`, ['music'])
  const repo = await ok<{ id: number }>(
    human.post('/api/repos', { data: { projectId: music.id, repoPath: e2eEnv().repoPath, name: 'named' } }),
  )
  const t = await ok<{ id: number }>(
    human.post(`/api/projects/${music.id}/tickets`, {
      data: { title: 'Closed by a call', status: 'review' },
    }),
  )
  // An agent cannot move it to done, whatever its stage.
  const doneKey = 'done'
  const agentMove = await agent.patch(`/api/tickets/${t.id}`, { data: { status: doneKey } })
  expect(agentMove.status()).toBe(403)
  // A ticket that names a repo: its approval is recorded but does not close it.
  const named = await ok<{ id: number }>(
    human.post(`/api/projects/${music.id}/tickets`, {
      data: { title: 'Named repo', status: 'review', repoId: repo.id },
    }),
  )
  await ok(human.put(`/api/tickets/${named.id}/approval`, { data: { verdict: 'approved' } }))
  // It moves to Approved, a stage of its own kind, not to a done stage.
  expect((await ok<{ stage: { kind: string } }>(human.get(`/api/tickets/${named.id}`))).stage.kind).toBe(
    'approved',
  )
})

test('a hand-off sent back from done loses its approval; an agent cannot close it from Approved', async ({
  human,
  agent,
}) => {
  const music = await createProject(human, `Sent back ${Date.now()}`, ['music'])
  const t = await ok<{ id: number }>(
    human.post(`/api/projects/${music.id}/tickets`, { data: { title: 'Sent back', status: 'review' } }),
  )
  await ok(human.put(`/api/tickets/${t.id}/approval`, { data: { verdict: 'approved' } }))
  // Sent back by the human, then sent to review again by an agent: not approved any more.
  await ok(human.patch(`/api/tickets/${t.id}`, { data: { status: 'in_progress' } }))
  await ok(agent.patch(`/api/tickets/${t.id}`, { data: { status: 'review' } }))
  const reworked = await ok<{ approvedAt: string | null; stage: { kind: string } }>(
    human.get(`/api/tickets/${t.id}`),
  )
  expect(reworked.stage.kind).toBe('review')
  expect(reworked.approvedAt).toBeNull()

  // An approved hand-off is not closed by an agent, whatever stage it is in.
  const held = await ok<{ id: number }>(
    human.post(`/api/projects/${music.id}/tickets`, { data: { title: 'Approved', status: 'in_progress' } }),
  )
  await ok(human.patch(`/api/tickets/${held.id}`, { data: { status: 'approved' } }))
  const closed = await agent.patch(`/api/tickets/${held.id}`, { data: { status: 'done' } })
  expect(closed.status()).toBe(403)
})

test('deleting a software ticket repo does not reopen it when its approval is taken back', async ({
  human,
}) => {
  const soft = await createProject(human, `Repo gone ${Date.now()}`)
  const repo = await ok<{ id: number }>(
    human.post('/api/repos', { data: { projectId: soft.id, repoPath: e2eEnv().repoPath, name: 'gone' } }),
  )
  const t = await ok<{ id: number }>(
    human.post(`/api/projects/${soft.id}/tickets`, {
      data: { title: 'Software', status: 'review', repoId: repo.id },
    }),
  )
  await ok(human.put(`/api/tickets/${t.id}/approval`, { data: { verdict: 'approved' } }))
  await ok(human.patch(`/api/tickets/${t.id}`, { data: { status: 'done' } }))
  await ok(human.delete(`/api/repos/${repo.id}`))
  await ok(human.put(`/api/tickets/${t.id}/approval`, { data: { verdict: null } }))
  // Done stays done: a software ticket reopens only as a pull request review does.
  expect((await ok<{ stage: { kind: string } }>(human.get(`/api/tickets/${t.id}`))).stage.kind).toBe('done')
})

test('a new project’s kinds are picked in any order: Software can go before another kind is there', async ({
  page,
  human,
  project,
}) => {
  await page.goto(`/projects/${project.id}`)
  await page.getByRole('button', { name: 'Project', exact: true }).click()
  await page.getByRole('button', { name: 'New project…' }).click()
  const dialog = page.getByRole('dialog', { name: 'New project' })
  const name = `EP ${Date.now()}`
  await dialog.getByLabel('Name', { exact: true }).fill(name)
  await dialog.getByRole('checkbox', { name: 'Software' }).click()
  await expect(dialog.getByRole('checkbox', { name: 'Software' })).not.toBeChecked()
  await expect(dialog.getByRole('status')).toHaveText('Pick at least one.')
  await expect(dialog.getByRole('button', { name: 'Create' })).toBeDisabled()
  await dialog.getByRole('checkbox', { name: 'Music' }).click()
  await expect(dialog.getByRole('status')).toBeHidden()
  await dialog.getByRole('button', { name: 'Create' }).click()
  await expect(dialog).toHaveCount(0)
  const made = (await ok<Project[]>(human.get('/api/projects'))).find((p) => p.name === name)!
  expect(made.kinds).toEqual(['music'])

  // Its settings save none either.
  await page.goto(`/settings?tab=project&project=${made.id}`)
  const kinds = page.getByRole('region', { name: 'What the project is for' })
  await kinds.getByRole('checkbox', { name: 'Music' }).click()
  await expect(kinds.getByRole('status')).toHaveText('Pick at least one.')
  await expect(kinds.getByRole('button', { name: 'Save' })).toBeDisabled()
  await human.delete(`/api/projects/${made.id}`)
})

test('the kind picker offers all ten kinds, and a professional kind hides the git pages', async ({
  page,
  human,
}) => {
  const lawyer = await createProject(human, `Firm ${Date.now()}`, ['lawyer'])
  expect(lawyer.kinds).toEqual(['lawyer'])
  await page.goto(`/projects/${lawyer.id}`)
  const nav = page.getByRole('navigation')
  await expect(nav.getByRole('link', { name: 'PR queue' })).toHaveCount(0)
  await expect(nav.getByRole('link', { name: 'Cleanup' })).toHaveCount(0)

  await page.goto(`/projects/${lawyer.id}/settings`)
  for (const label of [
    'Software',
    'Music',
    'Art',
    'Writing',
    'Video',
    'Research',
    'Lawyer',
    'Accountant',
    'Cybersecurity',
    'Life',
  ]) {
    await expect(page.getByRole('checkbox', { name: label, exact: true })).toHaveCount(1)
  }
  await expect(page.getByRole('checkbox', { name: 'Lawyer', exact: true })).toBeChecked()
  await expect(page.getByRole('checkbox', { name: 'Accountant', exact: true })).not.toBeChecked()
})

test('a project with no software kind shows no Runs settings; software keeps them', async ({
  page,
  human,
}) => {
  const music = await createProject(human, `Quiet ${Date.now()}`, ['music'])
  const soft = await createProject(human, `Loud ${Date.now()}`)

  await page.goto(`/projects/${music.id}/settings`)
  await expect(page.getByRole('region', { name: 'Runs' })).toHaveCount(0)
  await page.goto(`/projects/${soft.id}/settings`)
  await expect(page.getByRole('region', { name: 'Runs' })).toBeVisible()
})

test('the lead kind names the Ongoing page, a secondary kind does not, and software keeps its name', async ({
  page,
  human,
  project,
}) => {
  // Music sorts first, so it leads; the writing kind beside it names nothing.
  const studio = await createProject(human, `Studio names ${Date.now()}`, ['music', 'writing'])
  await page.goto(`/projects/${studio.id}`)
  const nav = page.getByRole('navigation')
  await expect(nav.getByRole('link', { name: 'Ongoing tracks' })).toBeVisible()
  await expect(nav.getByRole('link', { name: 'Ongoing features' })).toHaveCount(0)
  await page.goto(`/projects/${studio.id}/features`)
  await expect(page.getByRole('heading', { name: 'Ongoing tracks', exact: true })).toBeVisible()

  // The human makes writing the lead: the same project now names its board for writing.
  await ok(human.patch(`/api/projects/${studio.id}`, { data: { principalKind: 'writing' } }))
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Ongoing drafts', exact: true })).toBeVisible()

  // A software project keeps the words it always had.
  await page.goto(`/projects/${project.id}/features`)
  await expect(page.getByRole('heading', { name: 'Ongoing features', exact: true })).toBeVisible()
})

test('a new project of a non-software lead is offered its fault word as a tag', async ({ human }) => {
  const art = await ok<{ tagSuggestions: string[] }>(
    human.post('/api/projects', { data: { name: `Art tags ${Date.now()}`, kinds: ['art'] } }),
  )
  expect(art.tagSuggestions).toEqual(['Revision', 'Report'])
})

test('the search palette names the board for the project lead kind', async ({ page, human }) => {
  const drafts = await createProject(human, `Palette names ${Date.now()}`, ['writing'])
  await page.goto(`/projects/${drafts.id}/features`)
  await page.keyboard.press('Control+f')
  await expect(page.getByRole('combobox', { name: 'Search the board' })).toBeVisible()
  await expect(page.getByRole('option').filter({ hasText: 'Ongoing drafts' }).first()).toBeVisible()
})

test('the New ticket window gives no repo to a project with no git side, as REST does', async ({
  page,
  human,
}) => {
  const music = await createProject(human, `Window ${Date.now()}`, ['music'])
  // A repo the project held while it was software: the window does not offer it, nor send it.
  await ok(
    human.post('/api/repos', { data: { projectId: music.id, repoPath: e2eEnv().repoPath, name: 'stored' } }),
  )
  await page.goto(`/projects/${music.id}/features`)
  await page.getByRole('button', { name: 'New ticket' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('combobox', { name: 'Repository' })).toHaveCount(0)
  await dialog.getByLabel('Title').fill('Mix by window')
  await dialog.getByRole('button', { name: 'Create' }).click()

  await expect
    .poll(async () => {
      const rows = await ok<{ title: string; repoId: number | null }[]>(
        human.get(`/api/projects/${music.id}/tickets?parent=root`),
      )
      return rows.find((r) => r.title === 'Mix by window')?.repoId
    })
    .toBeNull()
})
