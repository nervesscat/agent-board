import { openFeedTab, expect, test } from './fixtures'
import { writeReport } from './runReports'

test('a run report written through the MCP shows in the Timeline card’s reports window', async ({
  page,
  api,
  project,
  agent,
}) => {
  const t = await api.ticket({ title: 'Import the ledger' })
  const other = await api.ticket({ title: 'Unrelated work' })
  await writeReport(agent, project.id, t.id, {
    agent: 'hunt',
    round: 2,
    branch: 'feat/ledger',
    headSha: 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0',
    briefedBy: 'orch',
    durationMs: 40 * 60_000,
    difficulty: 4,
    unverified: ['the flaky test was not rerun'],
    steps: [
      { name: 'read the diff', done: true, note: '' },
      { name: 'apply the checklists', done: false, note: 'no classification in the spec' },
    ],
    counts: { candidates: 2, dropped: 1, kept: 1 },
    sections: {
      brief: 'The brief missed the spec’s runbook; I found it in the ticket’s posts.',
      techniques: 'Reliability and injection checklists, picked from the API classification.',
      problems: 'One flaky unit test, rerun once.',
    },
  })
  await writeReport(agent, project.id, other.id, { agent: 'verify', sections: { evidence: 'x' } })

  await page.goto(`/projects/${project.id}/features/${t.id}`)
  // The Agents tab no longer lists them: the posts start right away.
  await openFeedTab(page, 'Agents')
  await expect(page.getByRole('region', { name: 'Run reports' })).toHaveCount(0)
  await expect(page.getByRole('list', { name: 'Run reports' })).toHaveCount(0)

  await page.getByRole('region', { name: 'Timeline' }).getByRole('button', { name: 'Reports (1)' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('heading', { name: 'Run reports' })).toBeVisible()
  await expect(dialog).toContainText('hunt')
  await expect(dialog).toContainText('round 2')
  // This ticket's own report only: the other ticket's report is not here.
  await expect(dialog).not.toContainText('verify')

  await dialog.getByRole('button', { name: /hunt/ }).click()
  await expect(dialog.getByRole('heading', { name: 'Run report: hunt round 2' })).toBeVisible()
  await expect(dialog).toContainText('40 min')
  await expect(dialog).toContainText('Difficulty')
  await expect(dialog).toContainText('4 / 5')
  await expect(dialog).toContainText('Not verified')
  await expect(dialog).toContainText('the flaky test was not rerun')
  await expect(dialog).toContainText('The brief missed the spec’s runbook')
  await expect(dialog).toContainText('Reliability and injection checklists')
  await expect(dialog).toContainText('apply the checklists')
  await expect(dialog).toContainText('no classification in the spec')
  await expect(dialog).toContainText('candidates: 2')
  await dialog.getByRole('button', { name: 'Close' }).click()
  await expect(dialog).toHaveCount(0)

  // A ticket no subagent reported on still has the button, and its window says so.
  const quiet = await api.ticket({ title: 'Nothing reported' })
  await page.goto(`/projects/${project.id}/features/${quiet.id}`)
  await openFeedTab(page, 'Agents')
  await expect(page.getByRole('region', { name: 'Run reports' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Reports', exact: true }).click()
  await expect(page.getByRole('dialog')).toContainText('No run reports yet.')
})

test('a project agent starts with the common part and keeps a template of its own', async ({
  page,
  project,
}) => {
  await page.goto(`/projects/${project.id}/agents`)
  await page.getByRole('button', { name: 'New agent' }).click()
  // It is long, so it stands folded in the form.
  const fold = page.getByRole('button', { name: 'Run report template', exact: true })
  const template = page.getByLabel('Run report template', { exact: true })
  await expect(fold).toHaveAttribute('aria-expanded', 'false')
  await expect(template).toHaveCount(0)
  await fold.click()
  await expect(template).toHaveValue(/the kind of run/)
  await page.getByLabel('Name', { exact: true }).fill('auditor')
  const own = '## The rule\n\nAudit the audit: one run report, before the hand-off.'
  await template.fill(own)
  await page.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(page.getByText('auditor', { exact: true })).toBeVisible()

  // Reopening the editor shows the template as it was saved.
  await page.getByRole('button', { name: 'Edit' }).click()
  await fold.click()
  await expect(template).toHaveValue(own)
})
