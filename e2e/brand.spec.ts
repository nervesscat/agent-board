import fs from 'node:fs'

import type { Locator, Page } from '@playwright/test'

import { expect, expectTooltip, ok, seededProject, test } from './fixtures'
import { LOOKS } from '#/themes'

/** The top bar's home link: the CrossBoard mark and wordmark. */
const homeLink = (page: Page) =>
  page.getByRole('banner').getByRole('link', { name: 'CrossBoard', exact: true })

async function box(locator: Locator) {
  const b = await locator.boundingBox()
  expect(b, 'element has a box').not.toBeNull()
  return b!
}

const near = (actual: number[], expected: number[], label: string) =>
  actual.forEach((v, i) =>
    expect(Math.abs(v - expected[i]), `${label}: ${actual} vs ${expected}`).toBeLessThanOrEqual(3),
  )

test('the tab names the page and its project, then CrossBoard, and follows a new page and a new name', async ({
  page,
  api,
  project,
  human,
}) => {
  const t = await api.ticket({ title: 'A ticket to open', status: 'todo' })
  await page.goto('/')
  await expect(page).toHaveTitle('CrossBoard')
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  await expect(page).toHaveTitle(`#${t.id} A ticket to open · ${project.name} · CrossBoard`)
  await ok(human.patch(`/api/tickets/${t.id}`, { data: { title: 'A ticket renamed' } }))
  await expect(page).toHaveTitle(`#${t.id} A ticket renamed · ${project.name} · CrossBoard`, {
    timeout: 15_000,
  })
  await page.getByRole('link', { name: 'Workflow', exact: true }).first().click()
  await expect(page).toHaveTitle(`Workflow · ${project.name} · CrossBoard`)
  await page.getByRole('banner').getByRole('link', { name: 'Settings' }).click()
  await expect(page).toHaveTitle('Settings · CrossBoard')
})

test('the top bar links home with the CrossBoard lockup', async ({ page }) => {
  const id = seededProject().id
  await page.goto(`/projects/${id}/repositories`)
  await expect(page.getByRole('heading', { name: 'Repositories' })).toBeVisible()
  const home = homeLink(page)
  await expect(home).toHaveCount(1)
  await expect(home).toHaveAttribute('href', '/')
  await expectTooltip(home, 'Home')
  await expect(page.getByRole('banner')).not.toContainText('Agent Board')
  await home.click()
  // Home keeps the project this page is in: the address names it.
  await expect(page).toHaveURL(new RegExp(`/\\?project=${id}$`))
  await expect(page.getByRole('heading', { name: 'Home', exact: true })).toBeVisible()
})

test('the lockup: a 22px mark, 8px from a 17px wordmark, centred in the bar', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/projects/${seededProject().id}/prs`)
  await expect(page.getByRole('heading', { name: 'PR queue' })).toBeVisible()
  const home = homeLink(page)
  const mark = home.locator('svg')
  const word = home.getByText('CrossBoard', { exact: true })

  await expect(mark).toHaveAttribute('viewBox', '0 0 64 64')
  await expect(mark).toHaveAttribute('aria-hidden', 'true')
  const m = await box(mark)
  expect(m.width).toBeCloseTo(22, 0)
  expect(m.height).toBeCloseTo(22, 0)
  const w = await box(word)
  expect(Math.abs(w.x - (m.x + m.width) - 8)).toBeLessThanOrEqual(1)
  const bar = await box(page.getByRole('banner').locator('nav'))
  expect(bar.height).toBe(48)
  const middle = bar.y + bar.height / 2
  expect(Math.abs(m.y + m.height / 2 - middle)).toBeLessThanOrEqual(1.5)
  expect(Math.abs(w.y + w.height / 2 - middle)).toBeLessThanOrEqual(1.5)

  const font = await word.evaluate(async (el) => {
    await document.fonts.ready
    const s = getComputedStyle(el)
    return {
      family: s.fontFamily,
      weight: s.fontWeight,
      size: parseFloat(s.fontSize),
      loaded: document.fonts.check(`700 ${s.fontSize} "CrossBoard Name"`),
    }
  })
  expect(font.family).toMatch(/^"CrossBoard Name"/)
  expect(font.weight).toBe('700')
  expect(font.size).toBe(17)
  expect(font.loaded).toBe(true)

  // The page's title is in the font of the name, the page itself in Geist.
  const family = (el: Locator) => el.evaluate((e) => getComputedStyle(e).fontFamily)
  expect(await family(page.getByRole('heading', { name: 'PR queue' }))).toMatch(/^"Gasoek One"/)
  expect(await family(page.locator('body'))).toMatch(/^"Geist Variable"/)

  // In the plain look the wordmark is the same, and the headings stay in Geist.
  await page.evaluate(() => localStorage.setItem('look', 'plain'))
  await page.reload()
  await expect(page.getByRole('heading', { name: 'PR queue' })).toBeVisible()
  expect(await family(word)).toMatch(/^"CrossBoard Name"/)
  expect(await family(page.getByRole('heading', { name: 'PR queue' }))).toMatch(/^"Geist Variable"/)
})

/** WCAG contrast of two sRGB colours. */
function contrast(a: number[], b: number[]) {
  const luminance = ([r, g, b]: number[]) => {
    const f = (v: number) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
  }
  const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m)
  return (x + 0.05) / (y + 0.05)
}

/** The colours the mark of the top bar is painted with now, and the bar's (null for a bar that is a picture). */
const markColours = (page: Page) =>
  homeLink(page).evaluate((link) => {
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
    const rgba = (colour: string) => {
      ctx.clearRect(0, 0, 1, 1)
      ctx.fillStyle = colour
      ctx.fillRect(0, 0, 1, 1)
      return Array.from(ctx.getImageData(0, 0, 1, 1).data)
    }
    const [board, edge, peg] = [...link.querySelectorAll('svg rect')].map((el) => getComputedStyle(el))
    const bar = getComputedStyle(link.closest('header')!)
    const ground = rgba(bar.backgroundColor)
    return {
      board: rgba(board.fill).slice(0, 3),
      edge: rgba(edge.stroke),
      peg: rgba(peg.fill).slice(0, 3),
      cable: rgba(getComputedStyle(link.querySelector('svg path')!).stroke).slice(0, 3),
      bar: bar.backgroundImage === 'none' && ground[3] === 255 ? ground.slice(0, 3) : null,
    }
  })

test('switching the look, or light and dark, changes the logo at once', async ({ page }) => {
  await page.goto('/settings')
  // The page stays open: nothing but the press changes the logo.
  const logos: string[] = []
  for (const press of [
    page.locator('button[data-look="plain"]'),
    page.locator('button[data-look="chalk"]'),
    page.locator('#theme').getByRole('tab', { name: 'Dark' }),
    page.locator('button[data-look="toy"]'),
    page.locator('button[data-look="plain"]'),
  ]) {
    await press.click()
    const { board, edge, cable, peg } = await markColours(page)
    logos.push(JSON.stringify([board, edge, cable, peg]))
  }
  expect(new Set(logos).size).toBe(logos.length)
})

test('the logo has colours of its own in every look, light and dark, and reads on its bar', async ({
  page,
}) => {
  await page.goto('/')
  await expect(homeLink(page)).toBeVisible()
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme })
    await page.reload()
    if (colorScheme === 'dark') await expect(page.locator('html')).toHaveClass(/\bdark\b/)
    const logos = new Set<string>()
    for (const look of ['plain', ...LOOKS.map((one) => one.slug)]) {
      await page.evaluate((slug) => {
        const root = document.documentElement
        root.toggleAttribute('data-toy', slug === 'toy')
        if (slug === 'toy' || slug === 'plain') root.removeAttribute('data-theme')
        else root.setAttribute('data-theme', slug)
      }, look)
      const at = `${look} ${colorScheme}`
      const c = await markColours(page)
      logos.add(JSON.stringify([c.board, c.edge, c.cable, c.peg]))
      expect(contrast(c.cable, c.board), `${at}: the cable on the board`).toBeGreaterThanOrEqual(3)
      expect(contrast(c.peg, c.board), `${at}: a peg on the board`).toBeGreaterThanOrEqual(3)
      if (c.bar) {
        const edge = c.edge[3] === 255 ? contrast(c.edge.slice(0, 3), c.bar) : 1
        const stands = Math.max(contrast(c.board, c.bar), edge)
        expect(stands, `${at}: the board on the bar`).toBeGreaterThanOrEqual(3)
      }
    }
    expect(logos.size, colorScheme).toBe(LOOKS.length + 1)
  }
})

test('a picked button colour leaves the logo readable', async ({ page }) => {
  await page.goto('/settings')
  // The looks whose logo is made of their primary colour, which the picked one changes.
  for (const look of ['terminal', 'zen'])
    for (const colour of ['#ffff00', '#000000', '#ffffff']) {
      await page.locator(`button[data-look="${look}"]`).click()
      await page.locator('#look-colour').fill(colour)
      const c = await markColours(page)
      expect(contrast(c.cable, c.board), `${look} ${colour}`).toBeGreaterThanOrEqual(3)
      if (c.bar) expect(contrast(c.board, c.bar), `${look} ${colour}`).toBeGreaterThanOrEqual(3)
    }
})

test('the head links the favicons, and the board serves them as they are', async ({ page, human }) => {
  const html = await (await human.get('/')).text()
  expect(html).toContain('<title>CrossBoard</title>')
  expect(html).toMatch(/<link rel="icon" type="image\/svg\+xml" href="\/favicon.svg"/)
  expect(html).toMatch(/<link rel="icon" type="image\/png" sizes="32x32" href="\/favicon-32.png"/)
  expect(html).toMatch(/<link rel="apple-touch-icon" sizes="180x180" href="\/apple-touch-icon.png"/)

  await page.goto('/')
  await expect(page.locator('link[rel="icon"][type="image/svg+xml"]')).toHaveAttribute('href', '/favicon.svg')
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute('href', '/apple-touch-icon.png')

  for (const [file, type] of [
    ['favicon.svg', 'image/svg+xml'],
    ['apple-touch-icon.png', 'image/png'],
    ['favicon-32.png', 'image/png'],
  ]) {
    // What a browser sends for a favicon, and a plain request.
    for (const headers of [{ 'Sec-Fetch-Dest': 'image' }, {}] as Record<string, string>[]) {
      const res = await page.request.get(`/${file}`, { headers })
      expect(res.status(), file).toBe(200)
      expect(res.headers()['content-type'], file).toContain(type)
      expect(Buffer.compare(await res.body(), fs.readFileSync(`public/${file}`)), file).toBe(0)
    }
  }
})

test('at 16px the tab icon reads on a light and on a dark tab bar', async ({ page }) => {
  // Drawn at 16 px from the start, as a tab does: a picture with no size of its own is scaled from a larger one.
  const sized = fs.readFileSync('public/favicon.svg', 'utf8').replace('<svg ', '<svg width="16" height="16" ')
  const icon = Buffer.from(sized).toString('base64')
  for (const bar of [
    [222, 225, 230],
    [32, 33, 36],
  ]) {
    const [cable, peg, board] = await page.evaluate(
      async ([src, ground]) => {
        const image = new Image()
        image.src = src as string
        await image.decode()
        const canvas = Object.assign(document.createElement('canvas'), { width: 16, height: 16 })
        const ctx = canvas.getContext('2d')!
        ctx.fillStyle = `rgb(${ground})`
        ctx.fillRect(0, 0, 16, 16)
        ctx.drawImage(image, 0, 0, 16, 16)
        // The middle of the cable, the middle of a peg and the board beside them.
        return [
          [8, 8],
          [7, 3],
          [2, 8],
        ].map(([x, y]) => Array.from(ctx.getImageData(x, y, 1, 1).data.slice(0, 3)))
      },
      [`data:image/svg+xml;base64,${icon}`, bar.join()],
    )
    near(cable, [255, 203, 61], 'the cable')
    near(board, [12, 111, 80], 'the board')
    expect(contrast(cable, board)).toBeGreaterThanOrEqual(3)
    expect(contrast(peg, board)).toBeGreaterThanOrEqual(3)
    // On either bar something of the icon stands out from the bar itself.
    expect(Math.max(contrast(board, bar), contrast(cable, bar))).toBeGreaterThanOrEqual(3)
  }
})

test('with the test mode badge the top bar fits every width from 640 to 768px without sideways scroll', async ({
  page,
}) => {
  for (const width of [640, 676, 683, 700, 720, 727, 767, 768]) {
    await page.setViewportSize({ width, height: 800 })
    for (const url of [
      `/projects/${seededProject().id}/repositories`,
      `/projects/${seededProject().id}/prs`,
    ]) {
      const at = `${width}px ${url}`
      await page.goto(url)
      await expect(page.getByRole('main').getByRole('heading').first(), at).toBeVisible()
      const bar = page.getByRole('banner')
      await expect(bar.getByText('test mode'), at).toBeVisible()
      // The last page link when the links are inline, the Pages menu when they are folded.
      const settings = bar.getByRole('link', { name: 'Settings' })
      const last = (await settings.isVisible()) ? settings : bar.getByRole('button', { name: 'Pages' })
      await expect(last, at).toBeVisible()
      await expect(last, at).toBeInViewport({ ratio: 1 })
      const b = await box(last)
      expect(b.x + b.width, at).toBeLessThanOrEqual(width)
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
        ),
        at,
      ).toBe(true)
    }
  }
})
