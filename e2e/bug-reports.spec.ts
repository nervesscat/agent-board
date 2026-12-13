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
    await sw.click()
    await expect(sw).toBeChecked()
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
    await dialog.getByRole('button', { name: 'Send report' }).click()
    await expect(dialog.getByRole('alert')).toContainText('Write what happened first.')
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
    await section.getByRole('button', { name: 'Try again' }).click()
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
})
