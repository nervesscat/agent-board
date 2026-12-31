import type { APIRequestContext, ElementHandle, Locator, Page } from '@playwright/test'

import type { Attachment, Project, ReportSettingsView, ReportsOverview } from '#/lib/api'
import { localDate } from '#/lib/format'
import { periodLabel } from '#/lib/reports'
import { pdf } from './files'
import { expect, ok, seedProject, test } from './fixtures'

test('sets the report prompt and a daily cadence, posts today’s report; an agent posts a PDF that opens', async ({
  page,
  project,
  human,
  agent,
}) => {
  const today = localDate()
  const label = periodLabel('daily', today)
  const monthDay = new Date(`${today}T00:00:00`).toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
  })
  // A shift that covers the whole day, every day: today's report is not due before the test is over.
  await ok(
    human.patch(`/api/projects/${project.id}/report-settings`, {
      data: { shiftStart: '00:00', shiftEnd: '23:59', workdays: [1, 2, 3, 4, 5, 6, 7] },
    }),
  )
  await page.goto(`/projects/${project.id}/daily`)
  const card = page.getByRole('region', { name: 'Report', exact: true })
  const settings = page.getByRole('region', { name: 'Report settings' })
  const calendar = page.getByRole('region', { name: 'Report calendar' })
  await expect(card.getByRole('switch', { name: 'Report' })).not.toBeChecked()
  await expect(calendar).toHaveCount(0)

  // The prompt, then the schedule, each saved on its own.
  await settings.getByRole('button', { name: /^Report settings/ }).click()
  const prompt = settings.getByRole('group', { name: 'Prompt' })
  await prompt.getByRole('button', { name: /^No report prompt yet/ }).click()
  await prompt.getByRole('textbox', { name: 'Report prompt' }).fill('Two lines: what shipped, what is next.')
  await prompt.getByRole('button', { name: 'Save' }).click()
  await expect(prompt.getByRole('textbox', { name: 'Report prompt' })).toBeHidden()
  await expect(prompt).toContainText('Two lines: what shipped, what is next.')
  // Due is only the schedule; the Report switch in the card's header turns the report on.
  const schedule = settings.getByRole('group', { name: 'Schedule' })
  await schedule.locator('#report-cadence').click()
  await expect(page.getByRole('option')).toHaveText(['Daily', 'Weekly'])
  await page.getByRole('option', { name: 'Daily' }).click()
  const toggle = card.getByRole('switch', { name: 'Report' })
  await expect(toggle).not.toBeChecked()
  await toggle.click()
  await expect(toggle).toBeChecked()
  await expect(settings).toContainText('daily by 11:59 PM, text')

  // Today is the only period (none before the report was turned on), not due yet.
  const day = (status: string) =>
    calendar.getByRole('button', { name: `${monthDay}: ${status}`, exact: true })
  await expect(calendar.getByRole('button', { name: /: (done|missing)$/ })).toHaveCount(0)
  await expect(day('upcoming')).toBeVisible()
  await expect(card).toContainText(label)
  await expect(card).toContainText('due 11:59 PM')

  await card.getByRole('button', { name: 'post the report' }).click()
  await card.getByRole('textbox', { name: `Report for ${label}` }).fill('Shipped the parser. Next: tests.')
  await card.getByRole('button', { name: 'Post', exact: true }).click()
  await expect(day('done')).toBeVisible()
  await expect(card).toContainText('Shipped the parser. Next: tests.')
  await expect(calendar.getByRole('listitem').filter({ hasText: 'done' })).toHaveText('done1')
  await expect(calendar.getByRole('listitem').filter({ hasText: 'missing' })).toHaveText('missing0')

  // An agent switches the report to a file and posts a PDF it uploaded: a newer version of today's.
  await ok(agent.patch(`/api/projects/${project.id}/report-settings`, { data: { format: 'file' } }))
  const file = await ok<Attachment & { url: string }>(
    agent.post('/api/uploads', {
      multipart: { file: { name: 'report.pdf', mimeType: 'application/pdf', buffer: pdf('Daily report') } },
    }),
  )
  await ok(
    agent.post(`/api/projects/${project.id}/reports`, { data: { period: today, attachmentIds: [file.id] } }),
  )

  await page.reload()
  await expect(settings).toContainText('daily by 11:59 PM, a file')
  await expect(day('done')).toBeVisible()
  const thumb = card.getByRole('link', { name: /report\.pdf/ })
  // pdf.js read it: the thumbnail counts its pages.
  await expect(thumb).toContainText('1 page')
  // The text report before it is kept as an earlier version.
  await expect(card.getByText('Shipped the parser. Next: tests.')).toHaveCount(0)
  await card.getByRole('button', { name: 'History (1)' }).click()
  await expect(card.getByText('Shipped the parser. Next: tests.')).toBeVisible()

  // A click opens it in the gallery; the file itself is served as a PDF.
  await thumb.click()
  const viewer = page.locator('iframe[title="report.pdf"]')
  await expect(viewer).toBeVisible()
  await expect(viewer).toHaveAttribute('src', file.url)
  const served = await page.request.get(file.url)
  expect(served.ok()).toBe(true)
  expect(served.headers()['content-type']).toContain('application/pdf')
  expect((await served.body()).subarray(0, 5).toString()).toBe('%PDF-')
})

/** A daily project whose report is never due during the test. */
const trackDaily = (human: APIRequestContext, projectId: number) =>
  ok(
    human.patch(`/api/projects/${projectId}/report-settings`, {
      data: { cadence: 'daily', shiftStart: '00:00', shiftEnd: '23:59', workdays: [1, 2, 3, 4, 5, 6, 7] },
    }),
  )

test('the reports overview has each tracked project’s report for the day', async ({ project, human }) => {
  const today = localDate()
  const other = await seedProject(human, `${project.name} other`)
  const untracked = await seedProject(human, `${project.name} untracked`)
  const waiting = await seedProject(human, `${project.name} waiting`)
  for (const p of [project, other, waiting]) await trackDaily(human, p.id)
  await ok(
    human.post(`/api/projects/${project.id}/reports`, {
      data: { body: '## Done\n- shipped the **parser**' },
    }),
  )
  await ok(human.post(`/api/projects/${other.id}/reports`, { data: { body: 'A first take.' } }))
  await ok(human.post(`/api/projects/${other.id}/reports`, { data: { body: '## Done\n- the docs' } }))

  // One entry per tracked project, none for the one that does not track reports.
  const overview = await ok<ReportsOverview>(human.get(`/api/reports/overview?date=${today}`))
  expect(overview.date).toBe(today)
  const byId = new Map(overview.projects.map((p) => [p.id, p]))
  expect(byId.has(untracked.id)).toBe(false)
  expect(byId.get(project.id)).toMatchObject({ period: today, status: 'done', versions: 1 })
  expect(byId.get(other.id)).toMatchObject({
    status: 'done',
    versions: 2,
    report: { body: '## Done\n- the docs' },
  })
  expect(byId.get(waiting.id)).toMatchObject({ status: 'upcoming', versions: 0, report: null })
})

const settingsOf = (human: APIRequestContext, projectId: number) =>
  ok<ReportSettingsView>(human.get(`/api/projects/${projectId}/report-settings`))

/** A name matched as it is written. */
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The PATCHes the page sends to the project's report settings, as their bodies. */
function patchesOf(page: Page, projectId: number) {
  const sent: unknown[] = []
  page.on('request', (r) => {
    if (r.method() === 'PATCH' && r.url().endsWith(`/api/projects/${projectId}/report-settings`))
      sent.push(r.postDataJSON())
  })
  return sent
}

test.describe('the Report switch', () => {
  const all = [1, 2, 3, 4, 5, 6, 7]
  const schedule = { cadence: 'daily', weekday: 3, shiftStart: '00:00', shiftEnd: '23:59', workdays: all }

  test('turns the report off and on at once from the card, with Undo, and the schedule comes back', async ({
    page,
    project,
    human,
  }) => {
    await ok(
      human.patch(`/api/projects/${project.id}/report-settings`, { data: { ...schedule, alertMinutes: 45 } }),
    )
    const sent = patchesOf(page, project.id)
    await page.goto(`/projects/${project.id}/daily`)
    const card = page.getByRole('region', { name: 'Report', exact: true })
    const calendar = page.getByRole('region', { name: 'Report calendar' })
    const clock = page.getByRole('img', { name: /^Shift / })
    const toggle = card.getByRole('switch', { name: 'Report' })
    // Seen without unfolding anything; when it is due is on the settings' line, right below.
    await expect(toggle).toBeVisible()
    await expect(toggle).toBeChecked()
    const settings = page.getByRole('region', { name: 'Report settings' })
    await expect(settings).toContainText('daily by 11:59 PM, text')
    await expect(calendar).toBeVisible()
    await expect(clock).toBeVisible()

    await toggle.click()
    await expect(toggle).not.toBeChecked()
    // Off is the switch with its word, and nothing else.
    await expect(card).toHaveText(/^Report\s*Off$/)
    await expect(settings).not.toContainText('daily by 11:59 PM')
    await expect(calendar).toHaveCount(0)
    await expect(clock).toHaveCount(0)
    expect(sent).toEqual([{ enabled: false }])
    expect(await settingsOf(human, project.id)).toMatchObject({
      enabled: false,
      ...schedule,
      alertMinutes: 45,
    })

    // Undo, offered in a toast, turns it back on with the same schedule.
    const toast = page.locator('[data-sonner-toast]').filter({ hasText: 'Report turned off' })
    await expect(toast).toBeVisible()
    await toast.getByRole('button', { name: 'Undo' }).click()
    await expect(toggle).toBeChecked()
    await expect(calendar).toBeVisible()
    await expect(clock).toBeVisible()
    expect(await settingsOf(human, project.id)).toMatchObject({
      enabled: true,
      ...schedule,
      alertMinutes: 45,
    })
    expect(sent).toEqual([{ enabled: false }, { enabled: true }])
  })

  test('while off the schedule says it is not used, saves without turning the report on, and Turn on uses it', async ({
    page,
    project,
    human,
  }) => {
    await ok(
      human.patch(`/api/projects/${project.id}/report-settings`, { data: { ...schedule, enabled: false } }),
    )
    await page.goto(`/projects/${project.id}/daily`)
    const card = page.getByRole('region', { name: 'Report', exact: true })
    const toggle = card.getByRole('switch', { name: 'Report' })
    const settings = page.getByRole('region', { name: 'Report settings' })
    await expect(toggle).not.toBeChecked()
    // The switch says its state in a word.
    await expect(card.getByText('Off', { exact: true })).toBeVisible()
    // Off, the settings have no time to say: the switch above says that it is off.
    await expect(settings.getByRole('button', { name: /^Report settings/ })).toHaveText('Report settings')
    await settings.getByRole('button', { name: /^Report settings/ }).click()
    const section = settings.getByRole('group', { name: 'Schedule' })
    const notice = section.getByText('The report is off, so this schedule is not used.')
    await expect(notice).toBeVisible()

    // Still editable: a weekly schedule is saved, and the report stays off.
    await section.locator('#report-cadence').click()
    await expect(page.getByRole('option')).toHaveText(['Daily', 'Weekly'])
    await page.getByRole('option', { name: 'Weekly' }).click()
    await section.getByRole('button', { name: 'Save' }).click()
    await expect.poll(async () => (await settingsOf(human, project.id)).cadence).toBe('weekly')
    expect(await settingsOf(human, project.id)).toMatchObject({
      enabled: false,
      cadence: 'weekly',
      weekday: 3,
    })
    await expect(toggle).not.toBeChecked()
    await expect(notice).toBeVisible()

    // Turn on, by keyboard: the report is on with that schedule, and the notice goes.
    await section.getByRole('button', { name: 'Turn on' }).focus()
    await page.keyboard.press('Enter')
    await expect(toggle).toBeChecked()
    await expect(card.getByText('On', { exact: true })).toBeVisible()
    await expect(notice).toHaveCount(0)
    await expect(settings).toContainText('weekly on Wednesdays by 11:59 PM, text')
    expect(await settingsOf(human, project.id)).toMatchObject({
      enabled: true,
      cadence: 'weekly',
      weekday: 3,
    })
  })

  test('keeps an unsaved schedule draft while it is switched, and Save while on keeps it on', async ({
    page,
    project,
    human,
  }) => {
    await ok(human.patch(`/api/projects/${project.id}/report-settings`, { data: schedule }))
    await page.goto(`/projects/${project.id}/daily`)
    const card = page.getByRole('region', { name: 'Report', exact: true })
    const toggle = card.getByRole('switch', { name: 'Report' })
    const settings = page.getByRole('region', { name: 'Report settings' })
    await settings.getByRole('button', { name: /^Report settings/ }).click()
    const section = settings.getByRole('group', { name: 'Schedule' })
    const remind = section.locator('#report-alert-minutes')
    await remind.fill('90')

    await toggle.click()
    await expect(toggle).not.toBeChecked()
    await expect(section.getByText('The report is off, so this schedule is not used.')).toBeVisible()
    await toggle.click()
    await expect(toggle).toBeChecked()
    await expect(remind).toHaveValue('90')
    const save = section.getByRole('button', { name: 'Save' })
    await expect(save).toBeEnabled()
    await save.click()
    await expect.poll(async () => (await settingsOf(human, project.id)).alertMinutes).toBe(90)
    expect(await settingsOf(human, project.id)).toMatchObject({ enabled: true })
    // Enter in the field saves too, as in the other settings.
    await remind.fill('75')
    await remind.press('Enter')
    await expect.poll(async () => (await settingsOf(human, project.id)).alertMinutes).toBe(75)
    await expect(toggle).toBeChecked()
  })

  test('is disabled while a change is on its way, sends it once, and goes back with Retry when it fails', async ({
    page,
    project,
    human,
  }) => {
    await ok(human.patch(`/api/projects/${project.id}/report-settings`, { data: schedule }))
    const url = `**/api/projects/${project.id}/report-settings`
    let patches = 0
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    await page.route(url, async (route) => {
      if (route.request().method() !== 'PATCH') return route.fallback()
      patches++
      await held
      await route.fallback()
    })
    await page.goto(`/projects/${project.id}/daily`)
    const card = page.getByRole('region', { name: 'Report', exact: true })
    const toggle = card.getByRole('switch', { name: 'Report' })

    // Saving: the switch already shows the change and takes no other.
    await toggle.click()
    await expect(toggle).not.toBeChecked()
    await expect(toggle).toBeDisabled()
    await toggle.dblclick({ force: true })
    await page.waitForTimeout(300)
    expect(patches).toBe(1)
    release()
    await expect(toggle).toBeEnabled()
    await expect(toggle).not.toBeChecked()
    await expect(card.getByRole('button', { name: 'Generate with claude' })).toHaveCount(0)
    expect(patches).toBe(1)
    await page.unroute(url)

    // Failed: back where it was, why beside it, and Retry sends it again.
    let fail = true
    await page.route(url, (route) => {
      if (route.request().method() !== 'PATCH' || !fail) return route.fallback()
      fail = false
      return route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'the database is busy' }),
      })
    })
    await toggle.click()
    const alert = card.getByRole('alert')
    await expect(alert).toContainText('Could not turn the report on.')
    await expect(alert).toContainText('the database is busy')
    await expect(toggle).not.toBeChecked()
    await expect(card.getByRole('button', { name: 'Generate with claude' })).toHaveCount(0)
    await alert.getByRole('button', { name: 'Retry' }).click()
    await expect(toggle).toBeChecked()
    await expect(alert).toHaveCount(0)
    // The switch shows the change while it is on its way; enabled again, the server has answered.
    await expect(toggle).toBeEnabled()
    await expect(toggle).toBeChecked()
    expect(await settingsOf(human, project.id)).toMatchObject({ enabled: true })
  })

  test('is reached by Tab right after the card title, toggles with Space, and shows its focus ring', async ({
    page,
    project,
    human,
  }) => {
    await ok(human.patch(`/api/projects/${project.id}/report-settings`, { data: schedule }))
    await page.goto(`/projects/${project.id}/daily`)
    const card = page.getByRole('region', { name: 'Report', exact: true })
    const toggle = card.getByRole('switch', { name: 'Report' })
    await expect(toggle).toBeChecked()
    // Tab from the title (the click only places the starting point, the title takes no focus).
    await card.getByRole('heading', { level: 2, name: 'Report', exact: true }).click()
    await page.keyboard.press('Tab')
    await expect(toggle).toBeFocused()
    expect(await toggle.evaluate((el) => el.matches(':focus-visible'))).toBe(true)
    expect(await toggle.evaluate((el) => getComputedStyle(el).boxShadow)).not.toBe('none')
    await page.keyboard.press('Space')
    await expect(toggle).not.toBeChecked()
    await expect(toggle).toBeEnabled()
    await expect.poll(async () => (await settingsOf(human, project.id)).enabled).toBe(false)
    await toggle.focus()
    await page.keyboard.press('Space')
    await expect(toggle).toBeChecked()
    await expect.poll(async () => (await settingsOf(human, project.id)).enabled).toBe(true)
  })

  test('Save waits while the switch’s change is on its way, then keeps the report off', async ({
    page,
    project,
    human,
  }) => {
    await ok(human.patch(`/api/projects/${project.id}/report-settings`, { data: schedule }))
    const sent = patchesOf(page, project.id)
    const url = `**/api/projects/${project.id}/report-settings`
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    await page.route(url, async (route) => {
      if (route.request().method() !== 'PATCH') return route.fallback()
      await held
      await route.fallback()
    })
    await page.goto(`/projects/${project.id}/daily`)
    const toggle = page
      .getByRole('region', { name: 'Report', exact: true })
      .getByRole('switch', { name: 'Report' })
    const settings = page.getByRole('region', { name: 'Report settings' })
    await settings.getByRole('button', { name: /^Report settings/ }).click()
    const section = settings.getByRole('group', { name: 'Schedule' })
    const save = section.getByRole('button', { name: 'Save' })
    await section.locator('#report-alert-minutes').fill('90')
    await expect(save).toBeEnabled()

    // While the off is on its way, Save would send the on/off it is about to replace.
    await toggle.click()
    await expect(toggle).toBeDisabled()
    await expect(save).toBeDisabled()
    release()
    await expect(toggle).toBeEnabled()
    await expect(save).toBeEnabled()
    await save.click()
    await expect.poll(async () => (await settingsOf(human, project.id)).alertMinutes).toBe(90)
    expect(await settingsOf(human, project.id)).toMatchObject({ enabled: false })
    expect(sent).toEqual([{ enabled: false }, expect.objectContaining({ alertMinutes: 90, enabled: false })])
    await expect(toggle).not.toBeChecked()
  })

  /** Holds the Schedule Save's PATCH (the one with a schedule in it) until released; the switch's go through. */
  async function holdSave(page: Page, projectId: number) {
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    await page.route(`**/api/projects/${projectId}/report-settings`, async (route) => {
      const body = route.request().method() === 'PATCH' ? route.request().postDataJSON() : null
      if (body && 'alertMinutes' in body) await held
      await route.fallback()
    })
    return release
  }

  test('the switch waits while a Save is on its way, so the Save never undoes it', async ({
    page,
    project,
    human,
  }) => {
    await ok(human.patch(`/api/projects/${project.id}/report-settings`, { data: schedule }))
    const release = await holdSave(page, project.id)
    await page.goto(`/projects/${project.id}/daily`)
    const toggle = page
      .getByRole('region', { name: 'Report', exact: true })
      .getByRole('switch', { name: 'Report' })
    const settings = page.getByRole('region', { name: 'Report settings' })
    await settings.getByRole('button', { name: /^Report settings/ }).click()
    const section = settings.getByRole('group', { name: 'Schedule' })
    await section.locator('#report-alert-minutes').fill('90')
    await section.getByRole('button', { name: 'Save' }).click()

    // The Save carries the on/off as it was: a change now would be undone when it lands.
    await expect(toggle).toBeDisabled()
    release()
    await expect.poll(async () => (await settingsOf(human, project.id)).alertMinutes).toBe(90)
    await expect(toggle).toBeEnabled()
    await toggle.click()
    await expect(toggle).not.toBeChecked()
    await expect(toggle).toBeEnabled()
    expect(await settingsOf(human, project.id)).toMatchObject({ enabled: false, alertMinutes: 90 })
  })

  test('Turn on waits while a Save is on its way, then turns the report on with it', async ({
    page,
    project,
    human,
  }) => {
    await ok(
      human.patch(`/api/projects/${project.id}/report-settings`, { data: { ...schedule, enabled: false } }),
    )
    const release = await holdSave(page, project.id)
    await page.goto(`/projects/${project.id}/daily`)
    const settings = page.getByRole('region', { name: 'Report settings' })
    await settings.getByRole('button', { name: /^Report settings/ }).click()
    const section = settings.getByRole('group', { name: 'Schedule' })
    const turnOn = section.getByRole('button', { name: 'Turn on' })
    await section.locator('#report-alert-minutes').fill('91')
    await section.getByRole('button', { name: 'Save' }).click()

    await expect(turnOn).toBeDisabled()
    release()
    await expect.poll(async () => (await settingsOf(human, project.id)).alertMinutes).toBe(91)
    await expect(turnOn).toBeEnabled()
    await turnOn.click()
    await expect(turnOn).toHaveCount(0)
    expect(await settingsOf(human, project.id)).toMatchObject({ enabled: true, alertMinutes: 91 })
  })

  test('Undo clicked while a Save is on its way goes after it, so the report ends on', async ({
    page,
    project,
    human,
  }) => {
    await ok(human.patch(`/api/projects/${project.id}/report-settings`, { data: schedule }))
    const sent = patchesOf(page, project.id)
    const release = await holdSave(page, project.id)
    await page.goto(`/projects/${project.id}/daily`)
    const toggle = page
      .getByRole('region', { name: 'Report', exact: true })
      .getByRole('switch', { name: 'Report' })
    const settings = page.getByRole('region', { name: 'Report settings' })
    await settings.getByRole('button', { name: /^Report settings/ }).click()
    const section = settings.getByRole('group', { name: 'Schedule' })
    await toggle.click()
    await expect(toggle).not.toBeChecked()
    await expect(toggle).toBeEnabled()
    const toast = page.locator('[data-sonner-toast]').filter({ hasText: 'Report turned off' })
    await expect(toast).toBeVisible()

    // The Save goes out with the report off; the Undo after it must not be overtaken by it.
    await section.locator('#report-alert-minutes').fill('90')
    await section.getByRole('button', { name: 'Save' }).click()
    await toast.getByRole('button', { name: 'Undo' }).click()
    await page.waitForTimeout(300)
    release()
    await expect.poll(async () => (await settingsOf(human, project.id)).alertMinutes).toBe(90)
    await expect.poll(async () => (await settingsOf(human, project.id)).enabled).toBe(true)
    await expect(toggle).toBeChecked()
    await expect(toggle).toBeEnabled()
    expect(sent).toEqual([
      { enabled: false },
      expect.objectContaining({ alertMinutes: 90, enabled: false }),
      { enabled: true },
    ])
  })

  test('Turn on that is refused goes back, with why beside it', async ({ page, project, human }) => {
    await ok(
      human.patch(`/api/projects/${project.id}/report-settings`, { data: { ...schedule, enabled: false } }),
    )
    await page.route(`**/api/projects/${project.id}/report-settings`, (route) =>
      route.request().method() !== 'PATCH'
        ? route.fallback()
        : route.fulfill({
            status: 500,
            contentType: 'application/json',
            body: JSON.stringify({ error: 'the database is busy' }),
          }),
    )
    await page.goto(`/projects/${project.id}/daily`)
    const settings = page.getByRole('region', { name: 'Report settings' })
    await settings.getByRole('button', { name: /^Report settings/ }).click()
    const section = settings.getByRole('group', { name: 'Schedule' })
    const turnOn = section.getByRole('button', { name: 'Turn on' })
    await turnOn.click()
    const alert = section.getByRole('alert')
    await expect(alert).toContainText('Could not turn the report on.')
    await expect(alert).toContainText('the database is busy')
    await expect(turnOn).toBeEnabled()
    await expect(section.getByText('The report is off, so this schedule is not used.')).toBeVisible()
    expect(await settingsOf(human, project.id)).toMatchObject({ enabled: false })
  })

  /**
   * Refuses the project's on/off PATCHes, each held until `release` once `hold` is called (a Save's go
   * through).
   */
  async function refuseOnOff(page: Page, projectId: number) {
    let patches = 0
    let held = Promise.resolve()
    let release = () => {}
    await page.route(`**/api/projects/${projectId}/report-settings`, async (route) => {
      const body = route.request().method() === 'PATCH' ? route.request().postDataJSON() : null
      if (!body || 'alertMinutes' in body) return route.fallback()
      patches++
      await held
      return route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'the database is busy' }),
      })
    })
    return {
      hold: () => (held = new Promise<void>((r) => (release = r))),
      release: () => release(),
      patches: () => patches,
    }
  }

  /** Whether keyboard focus is on this element. */
  const hasFocus = (el: ElementHandle<Node>) => el.evaluate((n) => n === document.activeElement)

  test('Turn on keeps keyboard focus while it is on its way and once it is refused, so Enter sends it again', async ({
    page,
    project,
    human,
  }) => {
    await ok(
      human.patch(`/api/projects/${project.id}/report-settings`, { data: { ...schedule, enabled: false } }),
    )
    const held = await refuseOnOff(page, project.id)
    held.hold()
    await page.goto(`/projects/${project.id}/daily`)
    const settings = page.getByRole('region', { name: 'Report settings' })
    await settings.getByRole('button', { name: /^Report settings/ }).click()
    const section = settings.getByRole('group', { name: 'Schedule' })
    const turnOn = section.getByRole('button', { name: 'Turn on' })
    const el = await turnOn.elementHandle()
    await turnOn.focus()
    await page.keyboard.press('Enter')

    // Saving: disabled, and the focus stays on it rather than dropping to the page.
    const saving = section.getByRole('button', { name: 'Saving…' })
    await expect(saving).toBeDisabled()
    expect(await hasFocus(el!)).toBe(true)
    // A second Enter while it is on its way sends nothing more.
    await page.keyboard.press('Enter')
    await page.waitForTimeout(300)
    expect(held.patches()).toBe(1)

    // Refused: still focused, so Enter right away sends it again.
    held.release()
    await expect(section.getByRole('alert')).toContainText('Could not turn the report on.')
    await expect(turnOn).toBeEnabled()
    expect(await hasFocus(el!)).toBe(true)
    await page.keyboard.press('Enter')
    await expect.poll(held.patches).toBe(2)
  })

  test('Retry of a refused switch change hands keyboard focus to the switch, which keeps it', async ({
    page,
    project,
    human,
  }) => {
    await ok(human.patch(`/api/projects/${project.id}/report-settings`, { data: schedule }))
    const held = await refuseOnOff(page, project.id)
    await page.goto(`/projects/${project.id}/daily`)
    const card = page.getByRole('region', { name: 'Report', exact: true })
    const toggle = card.getByRole('switch', { name: 'Report' })
    await toggle.focus()
    await page.keyboard.press('Space')
    const retry = card.getByRole('alert').getByRole('button', { name: 'Retry' })
    await expect(retry).toBeVisible()
    held.hold()
    await retry.focus()
    await page.keyboard.press('Enter')
    // The Retry goes with its alert as it is asked; the switch shows the change and has the focus.
    await expect(retry).toHaveCount(0)
    await expect(toggle).toBeDisabled()
    await expect(toggle).toBeFocused()
    // Refused again: the switch keeps it, and the Retry is back beside it.
    held.release()
    await expect(retry).toBeVisible()
    await expect(toggle).toBeEnabled()
    await expect(toggle).toBeFocused()
    expect(held.patches()).toBe(2)
  })

  test('Save keeps keyboard focus while it is on its way and once it is refused', async ({
    page,
    project,
    human,
  }) => {
    await ok(human.patch(`/api/projects/${project.id}/report-settings`, { data: schedule }))
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    await page.route(`**/api/projects/${project.id}/report-settings`, async (route) => {
      const body = route.request().method() === 'PATCH' ? route.request().postDataJSON() : null
      if (!body || !('alertMinutes' in body)) return route.fallback()
      await held
      return route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'the database is busy' }),
      })
    })
    await page.goto(`/projects/${project.id}/daily`)
    const settings = page.getByRole('region', { name: 'Report settings' })
    await settings.getByRole('button', { name: /^Report settings/ }).click()
    const section = settings.getByRole('group', { name: 'Schedule' })
    await section.locator('#report-alert-minutes').fill('90')
    const save = section.getByRole('button', { name: 'Save' })
    const el = await save.elementHandle()
    await save.focus()
    await page.keyboard.press('Enter')
    await expect(section.getByRole('button', { name: 'Saving…' })).toBeDisabled()
    expect(await hasFocus(el!)).toBe(true)
    release()
    await expect(page.getByText('the database is busy')).toBeVisible()
    await expect(save).toBeEnabled()
    expect(await hasFocus(el!)).toBe(true)
  })

  test('in the Brutalist look, Turn on and Save lie flat while on their way, as a disabled button does', async ({
    page,
    project,
    human,
  }) => {
    await page.addInitScript(() => localStorage.setItem('look', 'brutalist'))
    await ok(
      human.patch(`/api/projects/${project.id}/report-settings`, { data: { ...schedule, enabled: false } }),
    )
    let release = () => {}
    let held = Promise.resolve()
    await page.route(`**/api/projects/${project.id}/report-settings`, async (route) => {
      if (route.request().method() !== 'PATCH') return route.fallback()
      await held
      return route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'the database is busy' }),
      })
    })
    const hold = () => (held = new Promise<void>((r) => (release = r)))
    const shadow = (el: Locator) => el.evaluate((n) => getComputedStyle(n).boxShadow)
    await page.goto(`/projects/${project.id}/daily`)
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'brutalist')
    const settings = page.getByRole('region', { name: 'Report settings' })
    await settings.getByRole('button', { name: /^Report settings/ }).click()
    const section = settings.getByRole('group', { name: 'Schedule' })
    const turnOn = section.getByRole('button', { name: 'Turn on' })
    const save = section.getByRole('button', { name: 'Save' })

    // Enabled, a button stands on its shadow; disabled (nothing to save), it lies flat.
    await expect(save).toBeDisabled()
    expect(await shadow(save)).toBe('none')
    expect(await shadow(turnOn)).not.toBe('none')

    hold()
    await turnOn.focus()
    await page.keyboard.press('Enter')
    const turningOn = section.getByRole('button', { name: 'Saving…' })
    await expect(turningOn).toHaveAttribute('aria-disabled', 'true')
    await expect.poll(() => shadow(turningOn)).toBe('none')
    release()
    await expect(section.getByRole('alert')).toContainText('Could not turn the report on.')
    await expect.poll(() => shadow(turnOn)).not.toBe('none')

    await section.locator('#report-alert-minutes').fill('90')
    await expect(save).toBeEnabled()
    await expect.poll(() => shadow(save)).not.toBe('none')
    hold()
    await save.focus()
    await page.keyboard.press('Enter')
    const saving = section.getByRole('button', { name: 'Saving…' })
    await expect(saving).toHaveAttribute('aria-disabled', 'true')
    await expect.poll(() => shadow(saving)).toBe('none')
    release()
    await expect(page.getByText('the database is busy').first()).toBeVisible()
  })

  test('a refused Turn on gives way to a later change of the switch: only the last failure is shown', async ({
    page,
    project,
    human,
  }) => {
    await ok(
      human.patch(`/api/projects/${project.id}/report-settings`, { data: { ...schedule, enabled: false } }),
    )
    await page.route(`**/api/projects/${project.id}/report-settings`, (route) =>
      route.request().method() !== 'PATCH'
        ? route.fallback()
        : route.fulfill({
            status: 500,
            contentType: 'application/json',
            body: JSON.stringify({ error: 'the database is busy' }),
          }),
    )
    await page.goto(`/projects/${project.id}/daily`)
    const card = page.getByRole('region', { name: 'Report', exact: true })
    const toggle = card.getByRole('switch', { name: 'Report' })
    const settings = page.getByRole('region', { name: 'Report settings' })
    await settings.getByRole('button', { name: /^Report settings/ }).click()
    const section = settings.getByRole('group', { name: 'Schedule' })
    await section.getByRole('button', { name: 'Turn on' }).click()
    await expect(section.getByRole('alert')).toContainText('Could not turn the report on.')

    await toggle.click()
    await expect(card.getByRole('alert')).toContainText('Could not turn the report on.')
    await expect(section.getByRole('alert')).toHaveCount(0)
    await expect(toggle).not.toBeChecked()
    expect(await settingsOf(human, project.id)).toMatchObject({ enabled: false })
  })

  test('while Turn on is on its way the switch shows it, takes no other change, and Save waits', async ({
    page,
    project,
    human,
  }) => {
    await ok(
      human.patch(`/api/projects/${project.id}/report-settings`, { data: { ...schedule, enabled: false } }),
    )
    const sent = patchesOf(page, project.id)
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    await page.route(`**/api/projects/${project.id}/report-settings`, async (route) => {
      if (route.request().method() !== 'PATCH') return route.fallback()
      await held
      await route.fallback()
    })
    await page.goto(`/projects/${project.id}/daily`)
    const toggle = page
      .getByRole('region', { name: 'Report', exact: true })
      .getByRole('switch', { name: 'Report' })
    const settings = page.getByRole('region', { name: 'Report settings' })
    await settings.getByRole('button', { name: /^Report settings/ }).click()
    const section = settings.getByRole('group', { name: 'Schedule' })
    await section.locator('#report-alert-minutes').fill('90')
    await section.getByRole('button', { name: 'Turn on' }).click()

    // The card's switch shows the change on its way and takes no other; Save waits for it too.
    await expect(toggle).toBeChecked()
    await expect(toggle).toBeDisabled()
    await expect(section.getByRole('button', { name: 'Saving…' })).toBeDisabled()
    await expect(section.getByRole('button', { name: 'Save' })).toBeDisabled()
    await toggle.click({ force: true })
    await page.waitForTimeout(300)
    expect(sent).toEqual([{ enabled: true }])
    release()
    await expect.poll(async () => (await settingsOf(human, project.id)).enabled).toBe(true)
    await expect(toggle).toBeEnabled()
    await expect(toggle).toBeChecked()
    expect(sent).toEqual([{ enabled: true }])
  })

  test('Undo clicked while Turn on is on its way goes after it, so the report ends on', async ({
    page,
    project,
    human,
  }) => {
    await ok(human.patch(`/api/projects/${project.id}/report-settings`, { data: schedule }))
    const sent = patchesOf(page, project.id)
    await page.goto(`/projects/${project.id}/daily`)
    const toggle = page
      .getByRole('region', { name: 'Report', exact: true })
      .getByRole('switch', { name: 'Report' })
    await toggle.click()
    await expect(toggle).not.toBeChecked()
    await expect(toggle).toBeEnabled()
    const toast = page.locator('[data-sonner-toast]').filter({ hasText: 'Report turned off' })
    await expect(toast).toBeVisible()

    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    const order: boolean[] = []
    await page.route(`**/api/projects/${project.id}/report-settings`, async (route) => {
      if (route.request().method() !== 'PATCH') return route.fallback()
      order.push(route.request().postDataJSON().enabled)
      if (order.length === 1) await held
      await route.fallback()
    })
    const settings = page.getByRole('region', { name: 'Report settings' })
    await settings.getByRole('button', { name: /^Report settings/ }).click()
    await settings.getByRole('group', { name: 'Schedule' }).getByRole('button', { name: 'Turn on' }).click()
    await expect(toggle).toBeDisabled()
    await toast.getByRole('button', { name: 'Undo' }).click()
    await page.waitForTimeout(300)
    // The Undo waits for the Turn on rather than racing it.
    expect(order).toEqual([true])
    release()
    await expect.poll(() => order.length).toBe(2)
    await expect(toggle).toBeEnabled()
    await expect(toggle).toBeChecked()
    expect(await settingsOf(human, project.id)).toMatchObject({ enabled: true })
    expect(sent).toEqual([{ enabled: false }, { enabled: true }, { enabled: true }])
  })

  /**
   * Turns the report off (its toast stays up), on, then off again with that PATCH held until released;
   * `fail` refuses the held off (1) or the change after it (2). `leave` goes to the Roadmap and back
   * after the first off, so the switch that made it (and its toast's Undo) is not the one on the page.
   */
  async function offOnHeldOff(page: Page, projectId: number, fail?: 1 | 2, leave = false) {
    const sent = patchesOf(page, projectId)
    await page.goto(`/projects/${projectId}/daily`)
    const card = page.getByRole('region', { name: 'Report', exact: true })
    const toggle = card.getByRole('switch', { name: 'Report' })
    const toast = page.locator('[data-sonner-toast]').filter({ hasText: 'Report turned off' })
    await toggle.click()
    await expect(toast).toBeVisible()
    await expect(toggle).toBeEnabled()
    if (leave) {
      await page.locator('aside nav').getByRole('link', { name: 'Roadmap' }).click()
      await expect(page).toHaveURL(/\/roadmap$/)
      await page.goBack()
      await expect(page).toHaveURL(new RegExp(`/projects/${projectId}/daily$`))
      await expect(toggle).not.toBeChecked()
      await expect(toast).toBeVisible()
    }
    await toggle.click()
    await expect(toggle).toBeChecked()
    await expect(toggle).toBeEnabled()
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    let patches = 0
    await page.route(`**/api/projects/${projectId}/report-settings`, async (route) => {
      if (route.request().method() !== 'PATCH') return route.fallback()
      const n = ++patches
      if (n === 1) await held
      if (n !== fail) return route.fallback()
      return route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'the database is busy' }),
      })
    })
    await toggle.click()
    await expect(toggle).toBeDisabled()
    return { sent, card, toggle, toast, release }
  }

  test('Undo of an older toast clicked while a later off is on its way leaves no “turned off” toast once on', async ({
    page,
    project,
    human,
  }) => {
    await ok(human.patch(`/api/projects/${project.id}/report-settings`, { data: schedule }))
    const { sent, toggle, toast, release } = await offOnHeldOff(page, project.id)
    await toast.getByRole('button', { name: 'Undo' }).click()
    await expect(toast).toHaveCount(0)
    release()
    // The last click was the Undo: the report ends on, and the off before it does not say "turned off".
    await expect.poll(() => sent.length).toBe(4)
    await expect.poll(async () => (await settingsOf(human, project.id)).enabled).toBe(true)
    await expect(toggle).toBeEnabled()
    await expect(toggle).toBeChecked()
    await page.waitForTimeout(300)
    await expect(toast).toHaveCount(0)
    expect(sent).toEqual([{ enabled: false }, { enabled: true }, { enabled: false }, { enabled: true }])
  })

  test('a later off refused with an older toast’s Undo behind it: the Undo still runs, and the report ends on', async ({
    page,
    project,
    human,
  }) => {
    await ok(human.patch(`/api/projects/${project.id}/report-settings`, { data: schedule }))
    const { sent, card, toggle, toast, release } = await offOnHeldOff(page, project.id, 1)
    await toast.getByRole('button', { name: 'Undo' }).click()
    release()
    await expect.poll(() => sent.length).toBe(4)
    await expect.poll(async () => (await settingsOf(human, project.id)).enabled).toBe(true)
    await expect(toggle).toBeEnabled()
    await expect(toggle).toBeChecked()
    // The refused off is no longer what was asked: no Retry that would turn the report off again.
    await expect(card.getByRole('alert')).toHaveCount(0)
    await expect(toast).toHaveCount(0)
  })

  test('an older toast’s Undo refused after the later off lands says why, beside a switch that says Off', async ({
    page,
    project,
    human,
  }) => {
    await ok(human.patch(`/api/projects/${project.id}/report-settings`, { data: schedule }))
    const { sent, card, toggle, toast, release } = await offOnHeldOff(page, project.id, 2)
    await toast.getByRole('button', { name: 'Undo' }).click()
    release()
    await expect.poll(() => sent.length).toBe(4)
    const alert = card.getByRole('alert')
    await expect(alert).toContainText('Could not turn the report on.')
    await expect(alert).toContainText('the database is busy')
    await expect(toggle).toBeEnabled()
    await expect(toggle).not.toBeChecked()
    expect(await settingsOf(human, project.id)).toMatchObject({ enabled: false })
    // Retry is the way back on.
    await alert.getByRole('button', { name: 'Retry' }).click()
    await expect(toggle).toBeChecked()
    await expect(toggle).toBeEnabled()
    await expect(alert).toHaveCount(0)
    expect(await settingsOf(human, project.id)).toMatchObject({ enabled: true })
  })

  test('back on the page, a later off refused with an older toast’s Undo behind it leaves no Retry', async ({
    page,
    project,
    human,
  }) => {
    await ok(human.patch(`/api/projects/${project.id}/report-settings`, { data: schedule }))
    const { sent, card, toggle, toast, release } = await offOnHeldOff(page, project.id, 1, true)
    await toast.getByRole('button', { name: 'Undo' }).click()
    release()
    await expect.poll(() => sent.length).toBe(4)
    await expect.poll(async () => (await settingsOf(human, project.id)).enabled).toBe(true)
    await expect(toggle).toBeEnabled()
    await expect(toggle).toBeChecked()
    // The Undo came from the switch that has left the page; it is still the last ask.
    await page.waitForTimeout(300)
    await expect(card.getByRole('alert')).toHaveCount(0)
    expect(sent).toEqual([{ enabled: false }, { enabled: true }, { enabled: false }, { enabled: true }])
  })

  test('back on the page, an older toast’s Undo after a refused off takes its alert away as it is asked', async ({
    page,
    project,
    human,
  }) => {
    await ok(human.patch(`/api/projects/${project.id}/report-settings`, { data: schedule }))
    const { sent, card, toggle, toast, release } = await offOnHeldOff(page, project.id, 1, true)
    release()
    const alert = card.getByRole('alert')
    await expect(alert).toContainText('Could not turn the report off.')
    await expect(toggle).toBeEnabled()
    await expect(toggle).toBeChecked()

    // The Undo, held on its way: the refused off is no longer the last ask, so its Retry goes at once.
    let undo!: () => void
    const held = new Promise<void>((r) => (undo = r))
    await page.route(`**/api/projects/${project.id}/report-settings`, async (route) => {
      if (route.request().method() === 'PATCH') await held
      await route.fallback()
    })
    await toast.getByRole('button', { name: 'Undo' }).click()
    await expect(toggle).toBeDisabled()
    await expect(alert).toHaveCount(0)
    undo()
    await expect.poll(async () => (await settingsOf(human, project.id)).enabled).toBe(true)
    await expect(toggle).toBeEnabled()
    await expect(toggle).toBeChecked()
    await expect(alert).toHaveCount(0)
    expect(sent).toEqual([{ enabled: false }, { enabled: true }, { enabled: false }, { enabled: true }])
  })

  test('an older toast’s Undo refused with a newer toast’s Undo behind it says nothing once the report is on', async ({
    page,
    project,
    human,
  }) => {
    await ok(human.patch(`/api/projects/${project.id}/report-settings`, { data: schedule }))
    const sent = patchesOf(page, project.id)
    await page.goto(`/projects/${project.id}/daily`)
    const card = page.getByRole('region', { name: 'Report', exact: true })
    const toggle = card.getByRole('switch', { name: 'Report' })
    const toasts = page.locator('[data-sonner-toast]').filter({ hasText: 'Report turned off' })
    await toggle.click()
    await expect(toasts).toHaveCount(1)
    await expect(toggle).toBeEnabled()
    // The switch that made the first off leaves the page: its toast's Undo has no switch to show a failure.
    await page.locator('aside nav').getByRole('link', { name: 'Roadmap' }).click()
    await expect(page).toHaveURL(/\/roadmap$/)
    await page.goBack()
    await expect(page).toHaveURL(new RegExp(`/projects/${project.id}/daily$`))
    await expect(toggle).not.toBeChecked()
    await toggle.click()
    await expect(toggle).toBeChecked()
    await expect(toggle).toBeEnabled()
    await toggle.click()
    await expect(toggle).not.toBeChecked()
    await expect(toggle).toBeEnabled()
    await expect(toasts).toHaveCount(2)

    // The older toast's Undo is held, then refused; the newer toast's Undo is queued behind it.
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    let patches = 0
    await page.route(`**/api/projects/${project.id}/report-settings`, async (route) => {
      if (route.request().method() !== 'PATCH') return route.fallback()
      if (++patches !== 1) return route.fallback()
      await held
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'the database is busy' }),
      })
    })
    // Over the toasts they spread out and wait, so the older one (last in the list) can be reached.
    await toasts.first().hover()
    await toasts.last().getByRole('button', { name: 'Undo' }).click()
    await expect(toasts).toHaveCount(1)
    await toasts.getByRole('button', { name: 'Undo' }).click()
    await expect(toggle).toBeDisabled()
    release()
    await expect.poll(() => sent.length).toBe(5)
    await expect.poll(async () => (await settingsOf(human, project.id)).enabled).toBe(true)
    await expect(toggle).toBeEnabled()
    await expect(toggle).toBeChecked()
    // The refused Undo is not the last change: the queued one that turned the report on speaks for it.
    await page.waitForTimeout(300)
    await expect(page.locator('[data-sonner-toast][data-type="error"]')).toHaveCount(0)
    await expect(card.getByRole('alert')).toHaveCount(0)
    expect(sent).toEqual([
      { enabled: false },
      { enabled: true },
      { enabled: false },
      { enabled: true },
      { enabled: true },
    ])
  })

  test.describe('when the page moves to another project', () => {
    /** Two projects on, the other's shift ending a minute earlier so its card tells them apart. */
    async function twoProjects(human: APIRequestContext, project: Project) {
      const other = await seedProject(human, `Other of ${project.id} for the switch`)
      await ok(
        human.patch(`/api/projects/${project.id}/report-settings`, {
          data: { ...schedule, alertMinutes: 45 },
        }),
      )
      await ok(
        human.patch(`/api/projects/${other.id}/report-settings`, {
          data: { ...schedule, shiftEnd: '23:58', alertMinutes: 30 },
        }),
      )
      return other
    }
    const card = (page: Page) => page.getByRole('region', { name: 'Report', exact: true })
    const toggle = (page: Page) => card(page).getByRole('switch', { name: 'Report' })
    /** When the report is due, on the settings' line. */
    const due = (page: Page) => page.getByRole('region', { name: 'Report settings' })

    /** The other project's Daily page first, so it is known when the page comes back to it. */
    async function fromOther(page: Page, project: Project, other: Project) {
      await page.goto(`/projects/${other.id}/daily`)
      await expect(due(page)).toContainText('daily by 11:58 PM')
      await page.getByRole('button', { name: 'Project', exact: true }).click()
      await page.getByRole('button', { name: new RegExp(`^${escapeRe(project.name)}`) }).click()
      await expect(page).toHaveURL(new RegExp(`/projects/${project.id}/daily$`))
      await expect(due(page)).toContainText('daily by 11:59 PM')
    }
    async function backToOther(page: Page, other: Project) {
      await page.goBack()
      await expect(page).toHaveURL(new RegExp(`/projects/${other.id}/daily$`))
      await expect(due(page)).toContainText('daily by 11:58 PM')
    }

    test('a refused change and its Retry stay with their project', async ({ page, project, human }) => {
      const other = await twoProjects(human, project)
      const sentOther = patchesOf(page, other.id)
      await page.route(`**/api/projects/${project.id}/report-settings`, (route) =>
        route.request().method() !== 'PATCH'
          ? route.fallback()
          : route.fulfill({
              status: 400,
              contentType: 'application/json',
              body: JSON.stringify({ error: 'refused here' }),
            }),
      )
      await fromOther(page, project, other)
      await toggle(page).click()
      await expect(card(page).getByRole('alert')).toContainText('Could not turn the report off.')

      await backToOther(page, other)
      await expect(toggle(page)).toBeChecked()
      await expect(card(page).getByRole('alert')).toHaveCount(0)
      expect(sentOther).toEqual([])
      expect(await settingsOf(human, other.id)).toMatchObject({ enabled: true })
    })

    test('Undo turns back on the project it turned off, from the other project’s page too', async ({
      page,
      project,
      human,
    }) => {
      const other = await twoProjects(human, project)
      const sentOther = patchesOf(page, other.id)
      await fromOther(page, project, other)
      await toggle(page).click()
      await expect(toggle(page)).not.toBeChecked()
      const toast = page.locator('[data-sonner-toast]').filter({ hasText: 'Report turned off' })
      await expect(toast).toBeVisible()

      await backToOther(page, other)
      await toast.getByRole('button', { name: 'Undo' }).click()
      await expect.poll(async () => (await settingsOf(human, project.id)).enabled).toBe(true)
      expect(sentOther).toEqual([])
      await expect(toggle(page)).toBeChecked()
      await expect(toggle(page)).toBeEnabled()
    })

    const failedToast = (page: Page) => page.locator('[data-sonner-toast][data-type="error"]')

    test('a refused Undo from the other project’s page says why in a toast', async ({
      page,
      project,
      human,
    }) => {
      const other = await twoProjects(human, project)
      await fromOther(page, project, other)
      await toggle(page).click()
      await expect(toggle(page)).not.toBeChecked()
      const toast = page.locator('[data-sonner-toast]').filter({ hasText: 'Report turned off' })
      await expect(toast).toBeVisible()

      await backToOther(page, other)
      await page.route(`**/api/projects/${project.id}/report-settings`, (route) =>
        route.request().method() !== 'PATCH'
          ? route.fallback()
          : route.fulfill({
              status: 500,
              contentType: 'application/json',
              body: JSON.stringify({ error: 'the database is busy' }),
            }),
      )
      await toast.getByRole('button', { name: 'Undo' }).click()
      await expect(failedToast(page)).toContainText('Could not turn the report on.')
      await expect(failedToast(page)).toContainText('the database is busy')
      expect(await settingsOf(human, project.id)).toMatchObject({ enabled: false })
      // The other project's own switch shows nothing of it.
      await expect(toggle(page)).toBeChecked()
      await expect(card(page).getByRole('alert')).toHaveCount(0)
    })

    test('a refused Turn on keeps its alert when the other project’s Undo lands', async ({
      page,
      project,
      human,
    }) => {
      const other = await twoProjects(human, project)
      await ok(human.patch(`/api/projects/${project.id}/report-settings`, { data: { enabled: false } }))
      await page.route(`**/api/projects/${project.id}/report-settings`, (route) =>
        route.request().method() !== 'PATCH'
          ? route.fallback()
          : route.fulfill({
              status: 500,
              contentType: 'application/json',
              body: JSON.stringify({ error: 'the database is busy' }),
            }),
      )
      await page.goto(`/projects/${other.id}/daily`)
      await expect(due(page)).toContainText('daily by 11:58 PM')
      await toggle(page).click()
      const toast = page.locator('[data-sonner-toast]').filter({ hasText: 'Report turned off' })
      await expect(toast).toBeVisible()
      await page.getByRole('button', { name: 'Project', exact: true }).click()
      await page.getByRole('button', { name: new RegExp(`^${escapeRe(project.name)}`) }).click()
      await expect(page).toHaveURL(new RegExp(`/projects/${project.id}/daily$`))
      const settings = page.getByRole('region', { name: 'Report settings' })
      await settings.getByRole('button', { name: /^Report settings/ }).click()
      const section = settings.getByRole('group', { name: 'Schedule' })
      await section.getByRole('button', { name: 'Turn on' }).click()
      const alert = section.getByRole('alert')
      await expect(alert).toContainText('Could not turn the report on.')

      // Another project's change is not this project's last ask: the failure stays.
      await toast.getByRole('button', { name: 'Undo' }).click()
      await expect.poll(async () => (await settingsOf(human, other.id)).enabled).toBe(true)
      await page.waitForTimeout(300)
      await expect(alert).toContainText('the database is busy')
      expect(await settingsOf(human, project.id)).toMatchObject({ enabled: false })
    })

    test('a change refused after the page moved on says why in a toast', async ({ page, project, human }) => {
      const other = await twoProjects(human, project)
      let refuse!: () => void
      const refused = new Promise<void>((r) => (refuse = r))
      await page.route(`**/api/projects/${project.id}/report-settings`, async (route) => {
        if (route.request().method() !== 'PATCH') return route.fallback()
        await refused
        await route.fulfill({
          status: 400,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'refused here' }),
        })
      })
      await fromOther(page, project, other)
      await toggle(page).click()
      await expect(toggle(page)).toBeDisabled()

      await backToOther(page, other)
      refuse()
      await expect(failedToast(page)).toContainText('Could not turn the report off.')
      await expect(failedToast(page)).toContainText('refused here')
      await expect(card(page).getByRole('alert')).toHaveCount(0)
      expect(await settingsOf(human, project.id)).toMatchObject({ enabled: true })
    })

    test('back on the project while its change is on its way, the switch shows it and takes no other', async ({
      page,
      project,
      human,
    }) => {
      const other = await twoProjects(human, project)
      const sent = patchesOf(page, project.id)
      let release!: () => void
      const held = new Promise<void>((r) => (release = r))
      await page.route(`**/api/projects/${project.id}/report-settings`, async (route) => {
        if (route.request().method() !== 'PATCH') return route.fallback()
        await held
        await route.fallback()
      })
      await fromOther(page, project, other)
      await toggle(page).click()
      await expect(toggle(page)).toBeDisabled()

      await backToOther(page, other)
      await page.goForward()
      await expect(page).toHaveURL(new RegExp(`/projects/${project.id}/daily$`))
      await expect(due(page)).toContainText('daily by 11:59 PM')
      await expect(toggle(page)).not.toBeChecked()
      await expect(toggle(page)).toBeDisabled()
      await toggle(page).click({ force: true })
      await page.waitForTimeout(300)
      expect(sent).toEqual([{ enabled: false }])
      release()
      await expect(toggle(page)).toBeEnabled()
      await expect(toggle(page)).not.toBeChecked()
      expect(sent).toEqual([{ enabled: false }])
      await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'Report turned off' })).toHaveCount(
        1,
      )
    })

    test('the toasts of a change name its project once the page has moved on', async ({
      page,
      project,
      human,
    }) => {
      const other = await twoProjects(human, project)
      let refuse!: () => void
      const refused = new Promise<void>((r) => (refuse = r))
      await page.route(`**/api/projects/${project.id}/report-settings`, async (route) => {
        if (route.request().method() !== 'PATCH') return route.fallback()
        await refused
        await route.fulfill({
          status: 400,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'refused here' }),
        })
      })
      await fromOther(page, project, other)
      await toggle(page).click()
      await expect(toggle(page)).toBeDisabled()

      await backToOther(page, other)
      refuse()
      await expect(failedToast(page)).toContainText('Could not turn the report off.')
      await expect(failedToast(page)).toContainText(project.name)
      await expect(failedToast(page)).not.toContainText(other.name)

      // A change that lands names its project too: its toast outlives the page it was made on.
      await page.unroute(`**/api/projects/${project.id}/report-settings`)
      await page.goForward()
      await expect(due(page)).toContainText('daily by 11:59 PM')
      await toggle(page).click()
      const toast = page.locator('[data-sonner-toast]').filter({ hasText: 'Report turned off' })
      await expect(toast).toContainText(project.name)
      await backToOther(page, other)
      await expect(toast).toContainText(project.name)
    })

    test('an unsaved schedule draft stays with its project', async ({ page, project, human }) => {
      const other = await twoProjects(human, project)
      await fromOther(page, project, other)
      const settings = page.getByRole('region', { name: 'Report settings' })
      const head = settings.getByRole('button', { name: /^Report settings/ })
      await head.click()
      await settings.locator('#report-alert-minutes').fill('90')

      // Leaving would lose it, so the board asks first.
      const question = page.getByRole('alertdialog')
      await page.goBack()
      await expect(question).toContainText('Not saved yet: Schedule.')
      await question.getByRole('button', { name: 'Discard' }).click()
      await expect(page).toHaveURL(new RegExp(`/projects/${other.id}/daily$`))
      await expect(due(page)).toContainText('daily by 11:58 PM')
      if ((await head.getAttribute('aria-expanded')) !== 'true') await head.click()
      await expect(settings.locator('#report-alert-minutes')).toHaveValue('30')
      await expect(
        settings.getByRole('group', { name: 'Schedule' }).getByRole('button', { name: 'Save' }),
      ).toBeDisabled()
    })
  })
})
