import type { Page } from '@playwright/test'

import { mcpSetup, reviewSkillsInstall, sessionSkillInstall, skillInstall } from '#/lib/agents'
import { goldenRulesSkillInstall } from '#/lib/agents'
import { expect, expectTooltip, ok, test } from './fixtures'

/** The setup mode switch on the page (Automatic is the default): its name in English. */
const MODE = 'Setup mode: automatic or command'
/** The tailnet switch, shown when the board serves a tailnet address. */
const TAILNET_SWITCH = 'Use the Tailscale address'
/** A tailnet address the tests put on the page. The board under test serves none (sign-in is off). */
const TAILNET = 'https://board.example-tailnet.ts.net'
/** The icon beside the switch: which address the page writes now. */
const addressTip = (page: Page) => page.getByRole('button', { name: `About ${TAILNET_SWITCH}` })

/**
 * Makes the setup the page reads serve `tailnetUrl` (null: none), over the board's own answer: the
 * test board has no tailnet entrance, so the page is told the one it would be given.
 */
async function serveTailnet(page: Page, tailnetUrl: string | null) {
  await page.route('**/api/agent-setup', async (route) => {
    const response = await route.fetch()
    return route.fulfill({ response, json: { ...(await response.json()), tailnetUrl } })
  })
}

/** Sets the page to Command, where the copy-and-paste lines are; a no-op when it is Command already. */
async function command(page: Page) {
  const mode = page.getByRole('switch', { name: MODE })
  await expect(mode).toBeVisible()
  if ((await mode.getAttribute('aria-checked')) !== 'true') await mode.click()
  await expect(mode).toHaveAttribute('aria-checked', 'true')
}

/** Every line the Command mode page shows for `base`: the MCP setup, the skills and the review skills. */
const linesFor = (base: string) => [
  mcpSetup('claude', base, '').text,
  skillInstall('claude', 'bash', base, ''),
  sessionSkillInstall('claude', 'bash', base, ''),
  goldenRulesSkillInstall('claude', 'bash', base, ''),
  reviewSkillsInstall('bash', base, ''),
]

test('the switch is on by default, above the mode switch, when the board serves a tailnet address', async ({
  page,
}) => {
  await serveTailnet(page, TAILNET)
  await page.goto('/agents?shell=bash')
  const tailnet = page.getByRole('switch', { name: TAILNET_SWITCH })
  await expect(tailnet).toHaveAttribute('aria-checked', 'true')
  await expectTooltip(addressTip(page), `Commands and installs use ${TAILNET}.`)
  const mode = page.getByRole('switch', { name: MODE })
  expect((await tailnet.boundingBox())!.y).toBeLessThan((await mode.boundingBox())!.y)
})

test('in Command mode every line names the tailnet address while the switch is on, and the local board once it is off', async ({
  page,
  human,
}) => {
  const { boardUrl } = await ok<{ boardUrl: string }>(human.get('/api/agent-setup'))
  await serveTailnet(page, TAILNET)
  await page.goto('/agents?shell=bash')
  await command(page)
  const shown = (text: string) => page.getByText(text, { exact: true })
  for (const line of linesFor(TAILNET)) await expect(shown(line)).toBeVisible()
  for (const line of linesFor(boardUrl)) await expect(shown(line)).toHaveCount(0)

  await page.getByRole('switch', { name: TAILNET_SWITCH }).click()
  await expect(page).toHaveURL(/[?&]tailnet=off(&|$)/)
  await expectTooltip(addressTip(page), `Commands and installs use ${boardUrl}.`)
  for (const line of linesFor(boardUrl)) await expect(shown(line)).toBeVisible()
  for (const line of linesFor(TAILNET)) await expect(shown(line)).toHaveCount(0)
})

test('the choice is remembered: a reload and a new visit without ?tailnet keep it', async ({ page }) => {
  await serveTailnet(page, TAILNET)
  await page.goto('/agents?shell=bash')
  const tailnet = page.getByRole('switch', { name: TAILNET_SWITCH })
  await tailnet.click()
  await expect(page).toHaveURL(/[?&]tailnet=off(&|$)/)
  await page.reload()
  await expect(tailnet).toHaveAttribute('aria-checked', 'false')

  await page.goto('/agents')
  await expect(page).toHaveURL(/[?&]tailnet=off(&|$)/)
  await expect(tailnet).toHaveAttribute('aria-checked', 'false')

  await tailnet.click()
  await expect(page).toHaveURL(/[?&]tailnet=on(&|$)/)
  await page.goto('/agents')
  await expect(tailnet).toHaveAttribute('aria-checked', 'true')
})

test('with no tailnet address served there is no switch, and every line is the local board', async ({
  page,
  human,
}) => {
  const { boardUrl } = await ok<{ boardUrl: string }>(human.get('/api/agent-setup'))
  await serveTailnet(page, null)
  await page.goto('/agents?shell=bash')
  await command(page)
  await expect(page.getByRole('switch', { name: TAILNET_SWITCH })).toHaveCount(0)
  for (const line of linesFor(boardUrl)) await expect(page.getByText(line, { exact: true })).toBeVisible()
})

test('in Automatic mode the connect, the install and the status carry the switch', async ({ page }) => {
  const connects: unknown[] = []
  const installs: unknown[] = []
  const statusReads: string[] = []
  await serveTailnet(page, TAILNET)
  await page.route('**/api/agent-setup/mcp/connect', (route) => {
    connects.push(route.request().postDataJSON())
    return route.fulfill({
      json: { status: 'failed', at: new Date().toISOString(), reason: 'Not connected in this test.' },
    })
  })
  await page.route('**/api/agent-setup/skill/install', (route) => {
    installs.push(route.request().postDataJSON())
    return route.fulfill({ json: { at: new Date().toISOString(), files: [] } })
  })
  page.on('request', (r) => {
    if (new URL(r.url()).pathname === '/api/agent-setup/status') statusReads.push(new URL(r.url()).search)
  })

  await page.goto('/agents?shell=bash')
  await expect(page.getByRole('switch', { name: TAILNET_SWITCH })).toHaveAttribute('aria-checked', 'true')
  await expect.poll(() => statusReads.at(-1)).toContain('tailnet=1')
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect.poll(() => connects.at(-1)).toMatchObject({ client: 'claude', tailnet: true })
  await page.getByRole('button', { name: 'Install skills', exact: true }).click()
  await expect.poll(() => installs.at(-1)).toMatchObject({ kind: 'all', tailnet: true })

  await page.getByRole('switch', { name: TAILNET_SWITCH }).click()
  await expect(page).toHaveURL(/[?&]tailnet=off(&|$)/)
  await expect.poll(() => statusReads.at(-1)).toContain('tailnet=0')
  // The first answer was a failure, so the button now reads Retry.
  await page.getByRole('button', { name: /^(Connect|Retry)$/ }).click()
  await expect.poll(() => connects.at(-1)).toMatchObject({ client: 'claude', tailnet: false })
})

test('in Automatic mode a connected answer is not kept when the switch changes the address', async ({
  page,
}) => {
  const connects: unknown[] = []
  await serveTailnet(page, TAILNET)
  await page.route('**/api/agent-setup/mcp/connect', (route) => {
    connects.push(route.request().postDataJSON())
    return route.fulfill({ json: { status: 'connected', at: new Date().toISOString() } })
  })

  await page.goto('/agents?shell=bash')
  await expect(page.getByRole('switch', { name: TAILNET_SWITCH })).toHaveAttribute('aria-checked', 'true')
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
  const answer = page.getByRole('status', { name: 'Connected the MCP server' })
  await expect(answer).toBeVisible()

  await page.getByRole('switch', { name: TAILNET_SWITCH }).click()
  await expect(page).toHaveURL(/[?&]tailnet=off(&|$)/)
  await expect(answer).toHaveCount(0)
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect.poll(() => connects.at(-1)).toMatchObject({ client: 'claude', tailnet: false })
  await expect(answer).toBeVisible()
})

test('in Automatic mode an installed answer is not kept when the switch changes the address', async ({
  page,
}) => {
  const installs: unknown[] = []
  await serveTailnet(page, TAILNET)
  await page.route('**/api/agent-setup/skill/install', (route) => {
    installs.push(route.request().postDataJSON())
    return route.fulfill({ json: { at: new Date().toISOString(), files: [] } })
  })

  await page.goto('/agents?shell=bash')
  await expect(page.getByRole('switch', { name: TAILNET_SWITCH })).toHaveAttribute('aria-checked', 'true')
  await page.getByRole('button', { name: 'Install skills', exact: true }).click()
  await expect.poll(() => installs.at(-1)).toMatchObject({ kind: 'all', tailnet: true })
  const answer = page.getByRole('status', { name: 'Installed the skills' })
  await expect(answer).toBeVisible()

  await page.getByRole('switch', { name: TAILNET_SWITCH }).click()
  await expect(page).toHaveURL(/[?&]tailnet=off(&|$)/)
  await expect(answer).toHaveCount(0)
  await page.getByRole('button', { name: /^(Install|Update) skills?$/ }).click()
  await expect.poll(() => installs.at(-1)).toMatchObject({ kind: 'all', tailnet: false })
})

test('the Copy skill button fetches the skill that names the address the switch picks', async ({ page }) => {
  await serveTailnet(page, TAILNET)
  const skillReads: string[] = []
  page.on('request', (r) => {
    if (new URL(r.url()).pathname === '/api/agent-setup/skill') skillReads.push(new URL(r.url()).search)
  })
  await page.goto('/agents?shell=bash')
  await command(page)
  await expect.poll(() => skillReads.at(-1)).toContain('tailnet=1')
  await page.getByRole('switch', { name: TAILNET_SWITCH }).click()
  await expect.poll(() => skillReads.at(-1)).not.toContain('tailnet=1')
})

test('in Command mode the Install skill button writes the board skill at the address the switch picks', async ({
  page,
}) => {
  const installs: unknown[] = []
  await serveTailnet(page, TAILNET)
  await page.route('**/api/agent-setup/skill/install', (route) => {
    installs.push(route.request().postDataJSON())
    return route.fulfill({ json: { at: new Date().toISOString(), files: [] } })
  })
  await page.goto('/agents?shell=bash')
  await command(page)
  // The first Install skill is the board skill's, in step 2; the review skills' is further down.
  await page.getByRole('button', { name: 'Install skill', exact: true }).first().click()
  await expect.poll(() => installs.at(-1)).toMatchObject({ kind: 'skill', tailnet: true })
  await page.getByRole('switch', { name: TAILNET_SWITCH }).click()
  // After one install the button reads Update skill.
  await page
    .getByRole('button', { name: /^(Install|Update) skills?$/ })
    .first()
    .click()
  await expect.poll(() => installs.at(-1)).toMatchObject({ kind: 'skill', tailnet: false })
})

for (const colorScheme of ['light', 'dark'] as const) {
  test.describe(`the switch on a phone, in the ${colorScheme} theme`, () => {
    test.use({ colorScheme, viewport: { width: 390, height: 844 } })

    test('fits 390 px with no sideways scroll, and is reachable and works from the keyboard', async ({
      page,
    }) => {
      await serveTailnet(page, TAILNET)
      await page.goto('/agents?shell=bash')
      const html = page.locator('html')
      if (colorScheme === 'dark') await expect(html).toHaveClass(/\bdark\b/)
      else await expect(html).not.toHaveClass(/\bdark\b/)
      const tailnet = page.getByRole('switch', { name: TAILNET_SWITCH })
      await expect(tailnet).toBeVisible()
      for (const el of [tailnet, addressTip(page)]) {
        const box = (await el.boundingBox())!
        expect(box.x + box.width).toBeLessThanOrEqual(390)
        expect(box.x).toBeGreaterThanOrEqual(0)
      }
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      )
      expect(overflow).toBeLessThanOrEqual(0)

      // Focus and Space flip it, as a native switch does; the label flips it too.
      await tailnet.focus()
      await expect(tailnet).toBeFocused()
      await page.keyboard.press('Space')
      await expect(tailnet).toHaveAttribute('aria-checked', 'false')
      await page.getByText(TAILNET_SWITCH, { exact: true }).click()
      await expect(tailnet).toHaveAttribute('aria-checked', 'true')
    })
  })
}
