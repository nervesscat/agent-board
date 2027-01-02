import { type ChildProcess, spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'

import { type Browser, type BrowserContext, type Page, request as apiRequest } from '@playwright/test'

import { e2eEnv } from './env'
import { expect, test } from './fixtures'

/**
 * Signing in with passkeys in a real browser, on a board of its own: the run's build started with
 * sign-in on (BOARD_ENV=development, not test mode), on a free loopback port, on throwaway data with no
 * account. Chrome's virtual authenticator (CDP WebAuthn) stands in for the platform's passkeys. The
 * pages are on localhost, the RP ID passkeys on this machine use.
 */

test.describe.configure({ mode: 'serial' })

let board: ChildProcess
let origin = ''
let port = 0

/** A free loopback port: E2E_AUTH_PORT when set, else one the system picks. */
function freePort(): Promise<number> {
  if (process.env.E2E_AUTH_PORT) return Promise.resolve(Number(process.env.E2E_AUTH_PORT))
  return new Promise((resolve) => {
    const probe = net.createServer()
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as net.AddressInfo
      probe.close(() => resolve(port))
    })
  })
}

test.beforeAll(async () => {
  const { root } = e2eEnv()
  port = await freePort()
  origin = `http://localhost:${port}`
  const dataDir = fs.mkdtempSync(path.join(root, 'sign-in-'))
  board = spawn(process.execPath, ['.output-e2e/server/index.mjs'], {
    stdio: ['ignore', 'ignore', 'pipe'],
    env: {
      ...process.env,
      BOARD_ENV: 'development',
      AUTH: 'on',
      HOST: '127.0.0.1',
      PORT: String(port),
      NITRO_HOST: '127.0.0.1',
      NITRO_PORT: String(port),
      BOARD_URL: origin,
      DATA_DIR: dataDir,
      CLAUDE_HOME: path.join(root, 'home', '.claude'),
      STORAGE: 'local',
      PUBLIC_ORIGIN: '',
    },
  })
  board.stderr!.on('data', (d: Buffer) => process.stderr.write(d))
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}/api/health`)).ok) return
    } catch {}
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error(`the board with sign-in on did not answer on ${port}`)
})

test.afterAll(() => {
  board?.kill()
})

/** A browser context of its own, with a virtual platform authenticator that says yes at once. */
async function withPasskeys(browser: Browser): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ baseURL: origin })
  const page = await context.newPage()
  const cdp = await context.newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  })
  return { context, page }
}

const me = async (page: Page) => {
  const res = await page.request.get('/api/me', { headers: { accept: 'application/json' } })
  return { status: res.status(), body: res.ok() ? await res.json() : null }
}

let host: { context: BrowserContext; page: Page }

test('first boot: the board lands on /setup and gives no data before the account exists', async ({
  browser,
}) => {
  const api = await apiRequest.newContext({ baseURL: origin })
  const projects = await api.get('/api/projects', { headers: { accept: 'application/json' } })
  expect(projects.status()).toBe(409)
  expect(await projects.json()).toEqual({ error: expect.stringMatching(/^setup required/), code: 'setup' })
  await api.dispose()

  host = await withPasskeys(browser)
  await host.page.goto('/')
  await expect(host.page).toHaveURL(`${origin}/setup`)
  await expect(host.page.getByRole('heading', { name: 'Set up CrossBoard' })).toBeVisible()
  // Ready to type, and it says what a passkey is.
  await expect(host.page.getByLabel('Your name on the board')).toBeFocused()
  await expect(host.page.getByText(/fingerprint, face or PIN/)).toBeVisible()
})

test('setup creates the account and its passkey, signs the browser in, and is refused after', async () => {
  const { page } = host
  // No name: the page says so itself, in its own words, and nothing is sent.
  await page.getByLabel('Your name on the board').fill('')
  await page.getByRole('button', { name: 'Create passkey' }).click()
  await expect(page.getByRole('alert')).toHaveText('Fill in first: Your name on the board')
  await expect(page.getByLabel('Your name on the board')).toBeFocused()
  await page.getByLabel('Your name on the board').fill('Enrique')
  await page.getByLabel('This device').fill('E2E desktop')
  await page.getByRole('button', { name: 'Create passkey' }).click()
  await expect(page).toHaveURL(`${origin}/`)
  await expect(page.getByRole('link', { name: 'Settings' }).first()).toBeAttached()
  expect(await me(page)).toEqual({
    status: 200,
    body: expect.objectContaining({ actor: 'Enrique', agent: false, authOff: false }),
  })
  const cookie = (await host.context.cookies()).find((c) => c.name === `board_session_${port}`)!
  expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'Lax', secure: false })
  expect(cookie.expires * 1000 - Date.now()).toBeGreaterThan(89 * 86_400_000)

  // Setup again, from a browser without a session: the page moves on to the login, the call is refused.
  const api = await apiRequest.newContext({ baseURL: origin })
  const again = await api.post('/api/auth/setup/options', { data: { name: 'Mallory' } })
  expect(again.status()).toBe(409)
  const page2 = await api.get('/setup', { maxRedirects: 0 })
  expect(page2.status()).toBe(302)
  expect(page2.headers().location).toBe('/login')
  await api.dispose()
})

test('without a session a page goes to /login with the page to come back to, an API call gets 401', async () => {
  const api = await apiRequest.newContext({ baseURL: origin })
  const page = await api.get('/projects/1?x=1', { headers: { accept: 'text/html' }, maxRedirects: 0 })
  expect(page.status()).toBe(302)
  expect(page.headers().location).toBe('/login?next=%2Fprojects%2F1%3Fx%3D1')
  const call = await api.get('/api/projects', { headers: { accept: 'application/json' } })
  expect(call.status()).toBe(401)
  await api.dispose()
})

test('a refused prompt says so and Enter tries again', async ({ browser }) => {
  // An authenticator that holds no passkey of this board: the prompt answers no.
  const { context, page } = await withPasskeys(browser)
  await page.goto('/login')
  const button = page.getByRole('button', { name: 'Sign in with a passkey' })
  await expect(button).toBeFocused()
  const tries: string[] = []
  page.on('request', (r) => r.url().endsWith('/api/auth/login/options') && tries.push(r.url()))
  for (const count of [1, 2]) {
    await page.keyboard.press('Enter')
    await expect(page.getByRole('alert')).toHaveText('The passkey prompt was closed or timed out. Try again.')
    await expect(button).toBeFocused()
    expect(tries).toHaveLength(count)
  }
  await context.close()
})

test('signing out on Settings ends the session; the passkey signs back in on /login', async () => {
  const { page } = host
  await page.goto('/settings')
  const devices = page.getByRole('region', { name: 'Devices' })
  await expect(devices.getByRole('list', { name: 'Passkeys' })).toContainText('E2E desktop')
  await expect(devices.getByRole('list', { name: 'Sessions' })).toContainText('this browser')
  const before = (await host.context.cookies()).find((c) => c.name === `board_session_${port}`)!.value
  // Browsers keep one cookie jar for every port of localhost: what a board on another port set stays.
  const neighbour = { name: `board_session_${port + 1}`, value: 'of-the-board-next-door', url: origin }
  await host.context.addCookies([neighbour])
  // A file and an answer the browser keeps while signed in.
  const kept = await page.evaluate(async () => {
    const sent = await fetch('/api/uploads', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'private.txt', base64: btoa('for my eyes') }),
    })
    const { url } = (await sent.json()) as { url: string }
    await (await fetch(url)).text()
    await (await fetch('/api/projects')).text()
    return [url, '/api/projects']
  })
  const readKept = () =>
    page.evaluate(
      (urls) =>
        Promise.all(
          urls.map((url) =>
            fetch(url, { cache: 'only-if-cached', mode: 'same-origin' }).then(
              (r) => r.ok,
              () => false,
            ),
          ),
        ),
      kept,
    )
  expect(await readKept()).toEqual([true, true])
  await devices.getByRole('button', { name: 'Sign out', exact: true }).first().click()
  await expect(page).toHaveURL(`${origin}/login`)
  expect((await me(page)).status).toBe(401)
  // Nothing of it is left to read without signing in, and Back does not bring the page back.
  expect(await readKept()).toEqual([false, false])
  await page.goBack()
  await expect(page).toHaveURL(/\/login/)
  await expect(page.getByRole('heading', { name: 'Devices' })).toHaveCount(0)
  const jar = await host.context.cookies()
  expect(jar.find((c) => c.name === `board_session_${port}`)).toBeUndefined()
  expect(jar.find((c) => c.name === neighbour.name)?.value).toBe(neighbour.value)
  // The old cookie is dead on the server, not just dropped by the browser.
  const api = await apiRequest.newContext({ baseURL: origin })
  const replay = await api.get('/api/me', {
    headers: { accept: 'application/json', cookie: `board_session_${port}=${before}` },
  })
  expect(replay.status()).toBe(401)
  await api.dispose()

  await page.goto('/login?next=%2Fsettings')
  await page.getByRole('button', { name: 'Sign in with a passkey' }).click()
  await expect(page).toHaveURL(`${origin}/settings`)
  expect(await me(page)).toMatchObject({ status: 200, body: { actor: 'Enrique', agent: false } })
})

test('another device enrols with a one-time link; revoking its passkey signs it out', async ({ browser }) => {
  const { page } = host
  await page.goto('/settings')
  const devices = page.getByRole('region', { name: 'Devices' })
  await devices.getByRole('button', { name: 'Add a device' }).click()
  // Nothing but this computer reaches this board: the link says so, and where that is changed for a phone.
  const made = devices.getByRole('status')
  await expect(made).toContainText('This link opens on this computer only, in another browser.')
  await made.getByRole('link', { name: 'Other devices (tailnet)' }).click()
  await expect(page).toHaveURL(/\/settings#tailnet$/)
  const url = await devices.locator('code').filter({ hasText: '/enroll?code=' }).first().innerText()
  expect(url.startsWith(`${origin}/enroll?code=`)).toBe(true)

  const other = await withPasskeys(browser)
  await other.page.goto(url)
  await other.page.getByLabel('This device').fill('Second browser')
  await other.page.getByRole('button', { name: 'Create passkey' }).click()
  await expect(other.page).toHaveURL(`${origin}/`)
  expect(await me(other.page)).toMatchObject({ status: 200, body: { actor: 'Enrique' } })

  // The link was used up.
  const used = await withPasskeys(browser)
  await used.page.goto(url)
  await used.page.getByLabel('This device').fill('Third browser')
  await used.page.getByRole('button', { name: 'Create passkey' }).click()
  await expect(used.page.getByRole('alert')).toHaveText(/used or expired/)
  await used.context.close()

  // With the entrance on there is a link for the new device, and the words are about that one.
  await page.route('**/api/auth/enrol-links', async (route) => {
    const answer = await (await route.fetch()).json()
    const tailnet = { where: 'tailnet', url: 'https://box.tail1234.ts.net/enroll?code=x' }
    await route.fulfill({ json: { ...answer, links: [tailnet, ...answer.links] } })
  })
  await devices.getByRole('button', { name: 'Add a device' }).click()
  await expect(made).toContainText('Open this link on the new device and create a passkey there.')
  await page.unroute('**/api/auth/enrol-links')

  await page.reload()
  const keys = devices.getByRole('list', { name: 'Passkeys' })
  await expect(keys).toContainText('Second browser')
  await keys.getByRole('button', { name: 'Revoke Second browser' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Revoke' }).click()
  await expect(keys).not.toContainText('Second browser')
  expect((await me(other.page)).status).toBe(401)
  await other.page.goto('/')
  await expect(other.page).toHaveURL(`${origin}/login?next=%2F`)
  // The host's own passkey is the last of this machine: it cannot be revoked.
  await expect(keys.getByRole('button', { name: 'Revoke E2E desktop' })).toHaveCount(0)
  await expect(keys).toContainText('last on this machine')
  await other.context.close()
  await host.context.close()
})

test('the sign-in page is light or dark as this browser picked for the board, else as the system is', async ({
  browser,
}) => {
  const shade = async (system: 'light' | 'dark', picked?: string) => {
    const context = await browser.newContext({ baseURL: origin, colorScheme: system })
    try {
      const page = await context.newPage()
      if (picked) await page.addInitScript((theme) => localStorage.setItem('theme', theme), picked)
      await page.goto('/login')
      return await page.locator('main').evaluate((el) => {
        const [r, g, b] = getComputedStyle(el).backgroundColor.match(/\d+/g)!.map(Number)
        return r! + g! + b! > 380 ? 'light' : 'dark'
      })
    } finally {
      await context.close()
    }
  }
  expect(await shade('light', 'dark')).toBe('dark')
  expect(await shade('dark', 'light')).toBe('light')
  expect(await shade('dark', 'system')).toBe('dark')
  expect(await shade('light')).toBe('light')
  expect(await shade('dark')).toBe('dark')
})
