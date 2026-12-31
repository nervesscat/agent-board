import { expect, test } from './fixtures'

// Bug and crash reports on the Settings page (README: "Bug and crash reports"), on the built board in test mode. The
// test board has no REPORTS_URL, so the send paths are driven by intercepting the board's own report routes, at the
// edge: the switch, the preview, the Report a bug dialog and its failure and success, the keyboard, and 390 px.

const SWITCH = 'Send crash reports'
const PREVIEW = 'Preview what is sent'
const REPORT = 'Report a bug'

/** The settings route as the page reads it: configured or not, the switch as the test set it. */
const settingsRoute = (state: { enabled: boolean; configured: boolean }) => ({
  enabled: state.enabled,
  configured: state.configured,
  queued: 0,
})

test.describe('bug and crash reports in Settings', () => {
  test('without REPORTS_URL the switch is off, disabled, and says why', async ({ page }) => {
    await page.goto('/settings')
    const sw = page.getByRole('switch', { name: SWITCH })
    await expect(sw).toBeDisabled()
    await expect(sw).not.toBeChecked()
    await expect(page.getByRole('alert').filter({ hasText: 'REPORTS_URL' })).toBeVisible()
  })

  test('Preview shows the exact body with nothing sent', async ({ page }) => {
    await page.goto('/settings')
    await page.getByRole('button', { name: PREVIEW }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    await expect(dialog.locator('pre')).toContainText('"kind": "bug"')
    await expect(dialog.locator('pre')).toContainText('"mode": "board"')
    await expect(dialog.locator('pre')).not.toContainText('Bearer')
  })

  test('a switch that is on sends its change to the board and shows it', async ({ page }) => {
    let state = { enabled: false, configured: true }
    let patched: unknown = null
    await page.route('**/api/reports/settings', async (route) => {
      if (route.request().method() === 'PATCH') {
        patched = route.request().postDataJSON()
        state = { ...state, enabled: (patched as { enabled: boolean }).enabled }
      }
      await route.fulfill({ json: settingsRoute(state) })
    })
    await page.goto('/settings')
    const sw = page.getByRole('switch', { name: SWITCH })
    await expect(sw).not.toBeChecked()
    // Its state is a word beside it, not only its colour.
    const row = page.locator('#reports').getByTestId('reports-switch')
    await expect(row).toHaveText('Off')
    await sw.click()
    await expect(sw).toBeChecked()
    await expect(row).toHaveText('On')
    expect(patched).toEqual({ enabled: true })
  })

  test('a failed send keeps what was written and says why; Send is once per press', async ({ page }) => {
    await page.route('**/api/reports/settings', (route) =>
      route.fulfill({ json: settingsRoute({ enabled: false, configured: true }) }),
    )
    let sends = 0
    await page.route('**/api/reports/bug', async (route) => {
      sends++
      await route.fulfill({ status: 503, json: { error: 'the collector did not answer' } })
    })
    await page.goto('/settings')
    await page.getByRole('button', { name: REPORT }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('What happened').fill('The board froze on start')
    await dialog.getByRole('button', { name: 'Send report' }).click()
    await expect(dialog.getByRole('alert')).toContainText('the collector did not answer')
    await expect(dialog.getByLabel('What happened')).toHaveValue('The board froze on start')
    expect(sends).toBe(1)
  })

  test('a sent report closes the dialog, and focus goes back to the button that opened it', async ({
    page,
  }) => {
    await page.route('**/api/reports/settings', (route) =>
      route.fulfill({ json: settingsRoute({ enabled: false, configured: true }) }),
    )
    await page.route('**/api/reports/bug', (route) => route.fulfill({ json: { state: 'sent' } }))
    await page.goto('/settings')
    const trigger = page.getByRole('button', { name: REPORT })
    await trigger.click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('What happened').fill('It froze')
    await dialog.getByRole('button', { name: 'Send report' }).click()
    await expect(dialog).toBeHidden()
    await expect(trigger).toBeFocused()
    await expect(page.getByText('Report sent. Thank you.')).toBeVisible()
  })

  test('an empty report is not sent, and Escape closes the dialog back to its button', async ({ page }) => {
    await page.route('**/api/reports/settings', (route) =>
      route.fulfill({ json: settingsRoute({ enabled: false, configured: true }) }),
    )
    let sends = 0
    await page.route('**/api/reports/bug', (route) => {
      sends++
      return route.fulfill({ json: { state: 'sent' } })
    })
    await page.goto('/settings')
    const trigger = page.getByRole('button', { name: REPORT })
    await trigger.focus()
    await page.keyboard.press('Enter')
    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    // Nothing written: Send looks off, says what is missing, and a press goes to it.
    const send = dialog.getByRole('button', { name: 'Send report' })
    await expect(send).toBeDisabled()
    await send.focus()
    await expect(page.locator('[data-slot="tooltip-content"]')).toContainText('Fill in first: What happened')
    await page.keyboard.press('Enter')
    await expect(dialog.getByRole('textbox', { name: 'What happened' })).toBeFocused()
    expect(sends).toBe(0)
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(trigger).toBeFocused()
  })

  test('the dialog fits 390 px wide with no sideways scroll', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.route('**/api/reports/settings', (route) =>
      route.fulfill({ json: settingsRoute({ enabled: false, configured: true }) }),
    )
    await page.goto('/settings')
    await page.getByRole('button', { name: REPORT }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect(overflow).toBeLessThanOrEqual(0)
  })
})

test.describe('bug and crash reports: the Settings states', () => {
  test('a double click on Send report sends one report', async ({ page }) => {
    await page.route('**/api/reports/settings', (route) =>
      route.fulfill({ json: settingsRoute({ enabled: false, configured: true }) }),
    )
    let sends = 0
    await page.route('**/api/reports/bug', async (route) => {
      sends++
      await new Promise((resolve) => setTimeout(resolve, 1_500))
      await route.fulfill({ json: { state: 'sent' } })
    })
    await page.goto('/settings')
    await page.getByRole('button', { name: REPORT }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('What happened').fill('It froze twice')
    await dialog.getByRole('button', { name: 'Send report' }).dblclick()
    await expect(dialog).toBeHidden()
    expect(sends).toBe(1)
  })

  test('text typed while a send is pending stays in the draft when the send succeeds', async ({ page }) => {
    await page.route('**/api/reports/settings', (route) =>
      route.fulfill({ json: settingsRoute({ enabled: false, configured: true }) }),
    )
    let release: () => void = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const sent: { message: string }[] = []
    await page.route('**/api/reports/bug', async (route) => {
      sent.push(route.request().postDataJSON() as { message: string })
      await held
      await route.fulfill({ json: { state: 'sent' } })
    })
    await page.goto('/settings')
    await page.getByRole('button', { name: REPORT }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('What happened').fill('The first words')
    await dialog.getByRole('button', { name: 'Send report' }).click()
    await expect.poll(() => sent.length).toBe(1)
    // The send is pending and the box stays editable: the person types more into it.
    await dialog
      .getByLabel('What happened')
      .fill('The first words and KEEPME typed while the send was pending')
    release()
    await expect(dialog).toBeHidden()
    expect(sent[0].message).toBe('The first words')
    await page.getByRole('button', { name: REPORT }).click()
    await expect(page.getByRole('dialog').getByLabel('What happened')).toHaveValue(
      'The first words and KEEPME typed while the send was pending',
    )
  })

  test('the switch shows the change at once, while the board is still saving it', async ({ page }) => {
    let release: () => void = () => {}
    let state = { enabled: false, configured: true }
    await page.route('**/api/reports/settings', async (route) => {
      if (route.request().method() === 'PATCH') {
        state = { ...state, enabled: (route.request().postDataJSON() as { enabled: boolean }).enabled }
        await new Promise<void>((resolve) => {
          release = resolve
        })
      }
      await route.fulfill({ json: settingsRoute(state) })
    })
    await page.goto('/settings')
    const sw = page.getByRole('switch', { name: SWITCH })
    await sw.click()
    await expect(sw).toBeChecked({ timeout: 500 })
    release()
    await expect(sw).toBeChecked()
  })

  test('a settings request that fails says so, with a way to try again', async ({ page }) => {
    let failing = true
    await page.route('**/api/reports/settings', (route) =>
      failing
        ? route.fulfill({ status: 500, json: { error: 'the settings could not be read' } })
        : route.fulfill({ json: settingsRoute({ enabled: false, configured: true }) }),
    )
    await page.goto('/settings')
    const section = page.locator('#reports')
    await expect(section.getByRole('alert')).toContainText('the settings could not be read')
    failing = false
    await section.getByRole('button', { name: 'Retry' }).click()
    await expect(page.getByRole('switch', { name: SWITCH })).toBeVisible()
  })

  test('the report says how many characters it has and stops at the 2000 limit', async ({ page }) => {
    await page.route('**/api/reports/settings', (route) =>
      route.fulfill({ json: settingsRoute({ enabled: false, configured: true }) }),
    )
    let sends = 0
    await page.route('**/api/reports/bug', (route) => {
      sends++
      return route.fulfill({ json: { state: 'sent' } })
    })
    await page.goto('/settings')
    await page.getByRole('button', { name: REPORT }).click()
    const dialog = page.getByRole('dialog')
    const send = dialog.getByRole('button', { name: 'Send report' })
    await dialog.getByLabel('What happened').fill('x'.repeat(2000))
    await expect(dialog.getByText('2000 / 2000')).toBeVisible()
    await expect(send).toBeEnabled()
    await dialog.getByLabel('What happened').fill('x'.repeat(2001))
    await expect(dialog.getByText('2001 / 2000')).toBeVisible()
    await expect(dialog.getByRole('alert')).toContainText('2000 characters')
    await expect(send).toBeDisabled()
    expect(sends).toBe(0)
  })

  test('a failed background refetch of the settings keeps an open Report a bug draft', async ({ page }) => {
    let failing = false
    let refusals = 0
    await page.route('**/api/reports/settings', (route) => {
      if (!failing) return route.fulfill({ json: settingsRoute({ enabled: false, configured: true }) })
      refusals++
      return route.fulfill({ status: 500, json: { error: 'the settings could not be read' } })
    })
    await page.goto('/settings')
    await page.getByRole('button', { name: REPORT }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('What happened').fill('The draft that must survive')
    // The settings go stale five seconds after they are read; a return to the page refetches only stale queries.
    await page.waitForTimeout(5_500)
    failing = true
    // Coming back to the page refetches every query that is stale, the settings among them.
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange', { bubbles: true })))
    // The app retries a failed read once: two refusals, then the error has settled on the page (a short wait for the render).
    await expect.poll(() => refusals).toBe(2)
    await page.waitForTimeout(1_000)
    await expect(dialog.getByLabel('What happened')).toHaveValue('The draft that must survive')
    // The dialog is open, so getByRole leaves the page behind it out; the section's own switch is found by its place.
    await expect(page.locator(`#reports [role="switch"][aria-label="${SWITCH}"]`)).toBeVisible()
  })
})

const REMOTE_NOTE = "The app's reports follow its local switch, not the board's."

test.describe('the note on a desktop app that shows a remote board', () => {
  test("says the app's reports follow its local switch, not the board's, on a remote board", async ({
    page,
  }) => {
    // The desktop app's window sets this marker before the page's scripts run (src/lib/desktopMode.ts).
    await page.addInitScript(() => {
      ;(window as unknown as { agentBoardDesktopMode: string }).agentBoardDesktopMode = 'remote'
    })
    await page.route('**/api/reports/settings', (route) =>
      route.fulfill({ json: settingsRoute({ enabled: false, configured: true }) }),
    )
    await page.goto('/settings')
    await expect(page.getByRole('switch', { name: SWITCH })).toBeVisible()
    await expect(page.locator('#reports').getByText(REMOTE_NOTE)).toBeVisible()
  })

  test('is not shown on a board opened in a browser', async ({ page }) => {
    await page.route('**/api/reports/settings', (route) =>
      route.fulfill({ json: settingsRoute({ enabled: false, configured: true }) }),
    )
    await page.goto('/settings')
    await expect(page.getByRole('switch', { name: SWITCH })).toBeVisible()
    await expect(page.locator('#reports').getByText(REMOTE_NOTE)).toHaveCount(0)
  })
})

test.describe('the reports section while its settings load', () => {
  test('shows its heading and a loading line while the settings are held, then the controls', async ({
    page,
  }) => {
    let release: () => void = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    await page.route('**/api/reports/settings', async (route) => {
      await held
      await route.fulfill({ json: settingsRoute({ enabled: false, configured: true }) })
    })
    await page.goto('/settings')
    const section = page.locator('#reports')
    await expect(section.getByRole('heading', { name: 'Bug and crash reports' })).toBeVisible()
    await expect(section.getByText('Loading report settings…')).toBeVisible()
    release()
    await expect(page.getByRole('switch', { name: SWITCH })).toBeVisible()
    await expect(section.getByText('Loading report settings…')).toHaveCount(0)
  })
})
