import type { Page } from '@playwright/test'

import type { Project } from '#/lib/api'
import { LOOKS } from '#/themes'
import { inDatabase } from './db'
import { expect, ok, test } from './fixtures'

/**
 * The count inside a selected tab, chip, toggle or menu item: the number must read in every look, in
 * light and dark, whichever control holds it is selected, pressed or highlighted. Each tab with a count is
 * clicked in turn and each menu option is highlighted in turn; every count on the page is measured with
 * the colours the browser actually paints (its own background composited over what is behind it, its
 * text over that).
 */

const SCHEMES = ['light', 'dark'] as const
/** '' is the default look, which has no look key. */
const LOOK_SLUGS = ['', ...LOOKS.map((look) => look.slug)]
/** WCAG AA for text: a count is small text. */
const MIN_TEXT_CONTRAST = 4.5

interface CounterRead {
  /** The page it was read on. */
  page: string
  /** The step of the walk it was read after. */
  step: string
  /** The number as shown. */
  value: string
  /** The control it sits in, as its text (cut short). */
  control: string
  /** Whether that control is selected, pressed, current or highlighted. */
  selected: boolean
  /** Contrast of the number against the box the count sits in. */
  text: number
  /** Contrast of the count's box against the control it sits in (1 when it has no box of its own). */
  box: number
  /** The number's colour and the control's colour as the browser computes them (for a failure's reading). */
  ink: string
  plate: string
  /** Contrast of the control's own label (its text, without the count) against the control's plate. */
  label: number
}

/** Runs in the page: every count inside a tab, chip, toggle, option or menu item, and how it reads. */
function readCounters(): Omit<CounterRead, 'page' | 'step'>[] {
  type RGBA = [number, number, number, number]
  const canvas = document.createElement('canvas')
  canvas.width = 1
  canvas.height = 1
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  // The canvas turns any CSS colour (oklch, color-mix, rgb with alpha) into 8-bit sRGB with its alpha.
  const rgba = (css: string): RGBA => {
    ctx.clearRect(0, 0, 1, 1)
    ctx.fillStyle = css
    ctx.fillRect(0, 0, 1, 1)
    const d = ctx.getImageData(0, 0, 1, 1).data
    return [d[0], d[1], d[2], d[3] / 255]
  }
  const over = (top: RGBA, below: number[]) => below.map((b, i) => top[i] * top[3] + b * (1 - top[3]))
  // The colour an element shows: its background and every ancestor's, composited from the page down.
  const shown = (el: Element): number[] => {
    const layers: RGBA[] = []
    for (let n: Element | null = el; n; n = n.parentElement) {
      const layer = rgba(getComputedStyle(n).backgroundColor)
      if (layer[3] > 0) layers.push(layer)
    }
    return layers.reverse().reduce((below: number[], top) => over(top, below), [255, 255, 255])
  }
  const luminance = (c: number[]) => {
    const [r, g, b] = c.slice(0, 3).map((v) => {
      const x = v / 255
      return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const contrast = (a: number[], b: number[]) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
    return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100
  }
  const CONTROL =
    '[data-slot="tabs-trigger"], [role="tab"], [aria-pressed], [role="option"], [role="menuitem"], [data-slot$="-item"]'
  const SELECTED =
    '[aria-selected="true"], [aria-pressed="true"], [aria-checked="true"], [aria-current="true"], [data-active], [data-highlighted], [data-selected="true"]'

  const reads: Omit<CounterRead, 'page' | 'step'>[] = []
  for (const count of document.querySelectorAll<HTMLElement>('span.tabular-nums')) {
    const value = count.textContent?.trim() ?? ''
    const control = count.closest<HTMLElement>(CONTROL)
    if (!control || !/^\d+$/.test(value)) continue
    const plate = shown(control)
    const own = rgba(getComputedStyle(count).backgroundColor)
    const box = own[3] > 0 ? over(own, plate) : plate
    const text = over(rgba(getComputedStyle(count).color), box)
    // The control's own words: the colour of its first text, not of the control (a menu item forces its text).
    const walker = document.createTreeWalker(control, NodeFilter.SHOW_TEXT)
    let textNode: Node | null = walker.nextNode()
    while (textNode && !textNode.textContent?.trim()) textNode = walker.nextNode()
    const wordsInk = textNode?.parentElement
      ? getComputedStyle(textNode.parentElement).color
      : getComputedStyle(control).color
    const labelInk = over(rgba(wordsInk), plate)
    reads.push({
      value,
      control: (control.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 60),
      selected: control.matches(SELECTED),
      text: contrast(text, box),
      box: contrast(box, plate),
      ink: getComputedStyle(count).color,
      plate: getComputedStyle(control).color + ' / ' + getComputedStyle(control).backgroundColor,
      label: contrast(labelInk, plate),
    })
  }
  return reads
}

/**
 * Walks one page: clicks each tab, chip or toggle that carries a count, then (where the page has a stage
 * menu with counts) highlights each of its options, and reads every count on the page after each step.
 */
async function walk(page: Page, path: string) {
  const reads: CounterRead[] = []
  const take = async (step: string) => {
    // Tabs and options ease their colours (a CSS transition): a colour is read once it has arrived.
    await page.waitForFunction(() =>
      document.getAnimations().every((a) => !(a instanceof CSSTransition) || a.playState !== 'running'),
    )
    for (const read of await page.evaluate(readCounters)) reads.push({ ...read, page: path, step })
  }
  const controls = page.locator('[data-slot="tabs-trigger"]:has(span.tabular-nums)')
  // The counts come with the page's data: wait for the page's first control, so a read never starts before them.
  await expect(
    page.locator('[data-slot="tabs-trigger"]:has(span.tabular-nums), #previews-stage').first(),
  ).toBeVisible()
  const total = await controls.count()
  for (let i = 0; i < total; i++) {
    await controls.nth(i).click()
    await take(`clicked ${(await controls.nth(i).textContent())?.replace(/\s+/g, ' ').trim()}`)
  }

  const menu = page.locator('#previews-stage')
  if (await menu.count()) {
    await menu.click()
    const options = page.getByRole('option')
    await expect(options.first()).toBeVisible()
    const shown = await options.count()
    for (let i = 0; i < shown; i++) {
      await options.nth(i).hover()
      await take(`highlighted ${(await options.nth(i).textContent())?.replace(/\s+/g, ' ').trim()}`)
    }
    await page.keyboard.press('Escape')
  }
  return reads
}

const unreadable = (read: CounterRead) => read.text < MIN_TEXT_CONTRAST

function seedPr(project: Project, number: number, waitingOn: 'me' | 'others', stage: 'pending' | 'reviewed') {
  const now = new Date().toISOString()
  inDatabase((db) =>
    db
      .prepare(
        `insert into prs (project_id, repo_id, number, title, url, author, head_ref, base_ref, head_sha,
           waiting_on, review_stage, updated_at, fetched_at, open, merged_at)
         values (?, ?, ?, ?, ?, 'someone', ?, 'main', 'abcdef1234567', ?, ?, ?, ?, 1, null)`,
      )
      .run(
        project.id,
        project.repos[0]!.id,
        number,
        `PR ${number}`,
        `https://github.com/example/repo/pull/${number}`,
        `branch-${number}`,
        waitingOn,
        stage,
        now,
        now,
      ),
  )
}

/** The pages whose counts are walked, with the names a failure reads by. */
const PAGES = [
  { path: 'prs', name: 'the PR queue' },
  { path: 'roadmap', name: 'Roadmap' },
  { path: 'previews', name: 'Previews' },
] as const

// One test per page, look and scheme: each stays well inside a test's time, and a failure names its page.
for (const look of LOOK_SLUGS) {
  for (const scheme of SCHEMES) {
    for (const { path, name } of PAGES) {
      test(`the counts on ${name} read in ${look || 'the default look'}, ${scheme}`, async ({
        page,
        project,
        human,
      }) => {
        seedPr(project, 8101, 'me', 'pending')
        seedPr(project, 8102, 'me', 'pending')
        seedPr(project, 8103, 'others', 'pending')
        seedPr(project, 8104, 'me', 'reviewed')
        await ok(human.get(`/api/projects/${project.id}/prs?refresh=1`))
        await page.addInitScript(
          ([savedLook, savedScheme]) => {
            localStorage.setItem('theme', savedScheme)
            if (savedLook) localStorage.setItem('look', savedLook)
            else localStorage.removeItem('look')
          },
          [look, scheme] as const,
        )
        await page.goto(`/projects/${project.id}/${path}`)
        const reads = await walk(page, path)
        await test
          .info()
          .attach('counts.json', { body: JSON.stringify(reads, null, 1), contentType: 'application/json' })
        expect(reads.length).toBeGreaterThan(0)
        const bad = reads.filter(unreadable)
        expect(bad, `counts under ${MIN_TEXT_CONTRAST}:1`).toEqual([])
      })
    }
  }
}
