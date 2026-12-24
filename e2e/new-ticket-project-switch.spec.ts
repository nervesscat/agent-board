import type { Page } from '@playwright/test'

import type { Project, Repo } from '#/lib/api'
import { e2eEnv } from './env'
import { expect, ok, seedProject, test } from './fixtures'

/** The New ticket dialog of the page the browser is on. */
const newTicketDialog = (page: Page) => page.getByRole('dialog', { name: 'New ticket' })

test("a New ticket after switching project does not send the other project's repo", async ({
  page,
  human,
  project,
}) => {
  test.setTimeout(90_000)
  // The first project has two repos, and its dialog picks the second one.
  const { repoPath } = e2eEnv()
  await ok<Repo>(human.post('/api/repos', { data: { projectId: project.id, repoPath, name: 'second' } }))
  const other: Project = await seedProject(human, `${project.name.slice(0, 40)} switched`)
  try {
    await page.goto(`/projects/${project.id}/features`)
    await page.getByRole('button', { name: 'New ticket', exact: true }).click()
    const first = newTicketDialog(page)
    await first.getByRole('combobox', { name: 'Repository' }).click()
    await page.getByRole('option', { name: 'second', exact: true }).click()
    await first.getByLabel('Title').fill('A draft kept across the switch')
    await page.keyboard.press('Escape')
    await expect(first).toBeHidden()

    // The same page, another project, from the top bar (no reload): the dialog starts with that project's own repo,
    // and the draft typed before is still there, as the other fields are.
    await page.getByRole('button', { name: 'Project', exact: true }).click()
    await page.getByRole('button').filter({ hasText: other.name }).click()
    await expect(page).toHaveURL(new RegExp(`/projects/${other.id}/features$`))
    await page.getByRole('button', { name: 'New ticket', exact: true }).click()
    const second = newTicketDialog(page)
    await expect(second.getByRole('combobox', { name: 'Repository' })).toHaveCount(0)
    await expect(second.getByLabel('Title')).toHaveValue('A draft kept across the switch')
    await second.getByLabel('Title').fill('Made after the switch')
    await second.getByRole('button', { name: 'Create', exact: true }).click()
    await expect(second).toBeHidden()

    const tickets = await ok<{ title: string }[]>(human.get(`/api/projects/${other.id}/tickets`))
    expect(tickets.map((t) => t.title)).toContain('Made after the switch')
  } finally {
    await human.delete(`/api/projects/${other.id}`)
  }
})
