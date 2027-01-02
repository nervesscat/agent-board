import type { APIRequestContext, Locator, Page } from '@playwright/test'

import type { ReportList } from '#/lib/api'
import { localDate, shiftDate } from '#/lib/format'
import { isoWeekday, periodLabel } from '#/lib/reports'
import { LOOK_SLUGS } from '#/themes'
import { inDatabase } from './db'
import { expect, ok, seedProject, test, tooltip } from './fixtures'

// A daily report left missing shows its reminder on every later test's pages once its shift has ended,
// so each test here turns its project's reports off when it is done (as `quiet()` does in dailyPage.ts).
test.afterEach(async ({ human, project }) => {
  await ok(human.patch(`/api/projects/${project.id}/report-settings`, { data: { cadence: 'off' } }))
})

// Every day here is local, like the board's. Last month is wholly past whatever today is, so its
// days are done, missing or off for sure; this month holds today and maybe days to come.
const today = localDate()
const first = `${today.slice(0, 7)}-01`
const lastMonthEnd = shiftDate(first, -1)
const lastMonth = `${lastMonthEnd.slice(0, 7)}-01`
const monthEnd = (day: string) => {
  const d = new Date(`${day}T00:00:00`)
  return localDate(new Date(d.getFullYear(), d.getMonth() + 1, 0))
}
/** The first Monday of last month: its whole week is in that month. */
const monday = (() => {
  let d = lastMonth
  while (isoWeekday(d) !== 1) d = shiftDate(d, 1)
  return d
})()
/** "October 6", as the calendar names a day. */
const named = (day: string) =>
  new Date(`${day}T00:00:00`).toLocaleDateString('en-US', { month: 'long', day: 'numeric' })

/** Tracking began on `since` (the API starts it the day the cadence is set). */
const trackSince = (projectId: number, since: string) =>
  inDatabase((db) =>
    db.prepare('update report_settings set since = ? where project_id = ?').run(since, projectId),
  )

const calendarOf = (page: Page) => page.getByRole('region', { name: 'Report calendar' })
const dayButton = (page: Page, day: string, status: string) =>
  calendarOf(page).getByRole('button', { name: `${named(day)}: ${status}`, exact: true })
/** The legend under the grid, with the month's counts: its marks' words are matched exactly, never as a substring. */
const legendOf = (page: Page) => calendarOf(page).locator('ul[aria-live="polite"]').getByRole('listitem')
const legend = (done: number | string, missing: number | string) => [
  `done${done}`,
  `missing${missing}`,
  'upcoming',
  'off',
]

async function report(human: APIRequestContext, projectId: number, period: string, body: string) {
  await ok(human.post(`/api/projects/${projectId}/reports`, { data: { period, body } }))
}

test('a month of daily reports: done, missing and off days, a day opens, the jump to a missing one', async ({
  page,
  project,
  human,
}) => {
  // 09:00 to 17:00, Monday to Friday, tracked since the first of last month.
  await ok(human.patch(`/api/projects/${project.id}/report-settings`, { data: { cadence: 'daily' } }))
  trackSince(project.id, lastMonth)
  const tuesday = shiftDate(monday, 1)
  const saturday = shiftDate(monday, 5)
  await report(human, project.id, monday, 'Monday shipped the parser.')
  // The day's activity: the post, moved to that Monday.
  inDatabase((db) =>
    db
      .prepare('update activity set "createdAt" = ? where project_id = ? and text like ?')
      .run(new Date(`${monday}T12:00:00`).toISOString(), project.id, 'posted the daily report%'),
  )

  // The calendar asks for the whole month on show.
  const thisMonth = page.waitForResponse((r) =>
    r.url().includes(`/api/projects/${project.id}/reports?from=${first}&to=${monthEnd(first)}`),
  )
  await page.goto(`/projects/${project.id}/daily`)
  await thisMonth
  const calendar = calendarOf(page)
  await expect(calendar.getByRole('grid')).toBeVisible()
  // Today has no report yet: upcoming or missing on a workday, off on a weekend.
  await expect(
    calendar.getByRole('button', { name: new RegExp(`^${named(today)}: (upcoming|missing|off)$`) }),
  ).toHaveCount(1)

  const previous = page.waitForResponse((r) =>
    r.url().includes(`/api/projects/${project.id}/reports?from=${lastMonth}&to=${lastMonthEnd}`),
  )
  await calendar.getByRole('button', { name: 'Go to the Previous Month' }).click()
  await previous
  await expect(dayButton(page, monday, 'done')).toBeVisible()
  await expect(dayButton(page, tuesday, 'missing')).toBeVisible()
  await expect(dayButton(page, saturday, 'off')).toBeVisible()
  await expect(dayButton(page, shiftDate(saturday, 1), 'off')).toBeVisible()
  // Every weekday of last month but that Monday is missing.
  let weekdays = 0
  for (let d = lastMonth; d <= lastMonthEnd; d = shiftDate(d, 1)) if (isoWeekday(d) <= 5) weekdays++
  await expect(legendOf(page)).toHaveText(legend(1, weekdays - 1))

  // A day opens on the page: its report, and its activity.
  const card = page.getByRole('region', { name: 'Report', exact: true })
  const day = page.waitForResponse((r) => r.url().includes(`/api/daily?date=${monday}`))
  await dayButton(page, monday, 'done').click()
  await day
  await expect(card).toContainText('Monday shipped the parser.')
  await expect(page.getByRole('region', { name: 'Activity' })).toContainText('1 action')

  // The nearest missing period after the one on show is the Tuesday after it.
  const next = calendar.getByRole('button', { name: 'Next missing' })
  await next.hover()
  await expect(tooltip(page)).toContainText(`Open ${periodLabel('daily', tuesday)},`)
  await next.click()
  await expect(card).toContainText(periodLabel('daily', tuesday))
  await expect(card.getByText('missing', { exact: true })).toBeVisible()
  // Beside its own day the hour says enough.
  await expect(card.getByText(/^due /)).toHaveText(/^due \d{1,2}:\d\d\s[AP]M$/)
})

test('the jump to a missing report shows only when one is missing', async ({ page, human }) => {
  const p = await seedProject(human, `nothing missing ${Date.now()}`)
  await ok(
    human.patch(`/api/projects/${p.id}/report-settings`, {
      data: { cadence: 'daily', shiftStart: '00:00', shiftEnd: '23:59', workdays: [1, 2, 3, 4, 5, 6, 7] },
    }),
  )
  await page.goto(`/projects/${p.id}/daily`)
  const calendar = calendarOf(page)
  await expect(dayButton(page, today, 'upcoming')).toBeVisible()
  await expect(legendOf(page)).toHaveText(legend(0, 0))
  await expect(calendar.getByRole('button', { name: 'Next missing' })).toHaveCount(0)
})

test('a whole month is listed, the days to come upcoming or off', async ({ project, human }) => {
  await ok(human.patch(`/api/projects/${project.id}/report-settings`, { data: { cadence: 'daily' } }))
  trackSince(project.id, lastMonth)
  const last = monthEnd(first)
  const list = await ok<ReportList>(human.get(`/api/projects/${project.id}/reports?from=${first}&to=${last}`))
  const days: string[] = []
  for (let d = last; d >= first; d = shiftDate(d, -1)) days.push(d)
  expect(list.periods.map((p) => p.period)).toEqual(days)
  for (const p of list.periods.filter((x) => x.period > today))
    expect(p.status, p.period).toBe(isoWeekday(p.period) <= 5 ? 'upcoming' : 'off')
  for (const p of list.periods.filter((x) => x.period < today))
    expect(p.status, p.period).toBe(isoWeekday(p.period) <= 5 ? 'missing' : 'off')
})

test('a weekly report marks its whole week', async ({ page, project, human }) => {
  await ok(
    human.patch(`/api/projects/${project.id}/report-settings`, {
      data: { cadence: 'weekly', weekday: 5 },
    }),
  )
  trackSince(project.id, shiftDate(monday, -7))
  await report(human, project.id, shiftDate(monday, 2), 'The week of the parser.')

  await page.goto(`/projects/${project.id}/daily`)
  await calendarOf(page).getByRole('button', { name: 'Go to the Previous Month' }).click()
  for (let i = 0; i < 7; i++) await expect(dayButton(page, shiftDate(monday, i), 'done')).toBeVisible()
  // The week after had its Friday pass without a report.
  for (let i = 7; i < 14; i++) await expect(dayButton(page, shiftDate(monday, i), 'missing')).toBeVisible()
  // Clicking any day of the week opens the week's report.
  await dayButton(page, shiftDate(monday, 4), 'done').click()
  await expect(page.getByRole('region', { name: 'Report', exact: true })).toContainText(
    'The week of the parser.',
  )
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

  test('the calendar fits, a tap opens a day, and its marks show in light and dark', async ({
    page,
    project,
    human,
  }) => {
    await ok(human.patch(`/api/projects/${project.id}/report-settings`, { data: { cadence: 'daily' } }))
    trackSince(project.id, lastMonth)
    await report(human, project.id, monday, 'Monday shipped the parser.')
    await page.goto(`/projects/${project.id}/daily`)
    const calendar = calendarOf(page)
    await calendar.getByRole('button', { name: 'Go to the Previous Month' }).tap()
    await dayButton(page, monday, 'done').tap()
    await expect(page.getByRole('region', { name: 'Report', exact: true })).toContainText(
      'Monday shipped the parser.',
    )
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth),
    ).toBe(false)

    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      if (colorScheme === 'dark') await expect(page.locator('html')).toHaveClass(/\bdark\b/)
      else await expect(page.locator('html')).not.toHaveClass(/\bdark\b/)
      const colors = await calendar.evaluate((el) => {
        const bg = (sel: string) => getComputedStyle(el.querySelector(sel)!).backgroundColor
        return {
          done: bg('i[data-status="done"]'),
          missing: bg('i[data-status="missing"]'),
          page: getComputedStyle(document.body).backgroundColor,
        }
      })
      expect(colors.done, colorScheme).not.toBe(colors.page)
      expect(colors.missing, colorScheme).not.toBe(colors.page)
      expect(colors.done, colorScheme).not.toBe(colors.missing)
      await calendar.screenshot({ path: test.info().outputPath(`report-calendar-${colorScheme}.png`) })
    }
  })
})

/** The plain look and every other one the board offers, each in light and dark. */
const LOOKS = ['plain', ...LOOK_SLUGS]
const SCHEMES = ['light', 'dark'] as const

/** Puts a look and a colour scheme on the page, and reloads the page there. */
async function applyLook(page: Page, look: string, colorScheme: (typeof SCHEMES)[number]) {
  await page.emulateMedia({ colorScheme })
  await page.evaluate((slug) => localStorage.setItem('look', slug), look)
  await page.reload()
}

test('the month grid is see-through: the card it sits on shows in every look, light and dark', async ({
  page,
  project,
  human,
}) => {
  test.setTimeout(3 * 60_000)
  await ok(human.patch(`/api/projects/${project.id}/report-settings`, { data: { cadence: 'weekly' } }))
  await page.goto(`/projects/${project.id}/daily`)
  for (const scheme of SCHEMES)
    for (const look of LOOKS) {
      await applyLook(page, look, scheme)
      const grid = calendarOf(page).locator('[data-slot="calendar"]')
      await expect(grid, `${look} ${scheme}`).toBeVisible()
      await expect(grid, `${look} ${scheme}`).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    }
})

test("today's marker sits on its day's button, not on the square cell behind it, in every look", async ({
  page,
  project,
  human,
}) => {
  test.setTimeout(3 * 60_000)
  await ok(human.patch(`/api/projects/${project.id}/report-settings`, { data: { cadence: 'daily' } }))
  await page.goto(`/projects/${project.id}/daily`)
  const missing: string[] = []
  for (const scheme of SCHEMES)
    for (const look of LOOKS) {
      await applyLook(page, look, scheme)
      const todayButton = calendarOf(page).getByRole('button', { name: new RegExp(`^${named(today)}: `) })
      const label = `${look} ${scheme}`
      await expect(todayButton, label).toHaveAttribute('data-today', 'true')
      await expect(todayButton.locator('xpath=ancestor::td[1]'), label).toHaveCSS(
        'background-color',
        'rgba(0, 0, 0, 0)',
      )
      // Round like an ordinary day: the same corner radius as another day button in the same grid.
      const otherButton = calendarOf(page).locator('button[data-day]:not([data-today])').first()
      await expect(todayButton, label).toHaveCSS(
        'border-top-left-radius',
        await otherButton.evaluate((el) => getComputedStyle(el).borderTopLeftRadius),
      )
      // Today's mark is a child element of the day button ([data-today-mark]): a 1px line of its own, so no
      // look's border, outline or focus ring is ever what draws it. It must paint, and it must show on the surface under it.
      const mark = await todayMark(todayButton)
      if (
        !mark.displayed ||
        mark.position !== 'absolute' ||
        !mark.covers ||
        mark.style !== 'solid' ||
        mark.width <= 0 ||
        mark.contrast < MARK_CONTRAST
      )
        missing.push(`${label}: ${JSON.stringify(mark)}`)
    }
  // Every look is read before the verdict, so a failure names each look it breaks.
  expect(missing, "today's mark does not paint, or is hard to see, in these looks").toEqual([])
})

/**
 * The contrast a today mark needs against the surface it sits on. WCAG 1.4.11 asks 3:1 for a graphic
 * that is the only way to tell a state apart, and today's mark is that for a day with nothing else
 * (the grid's day numbers say the date, not that it is today).
 */
const MARK_CONTRAST = 3

test("keyboard focus on today's day draws the look's focus, as a button focused by keyboard does, in every look", async ({
  page,
  project,
  human,
}) => {
  test.setTimeout(3 * 60_000)
  await ok(human.patch(`/api/projects/${project.id}/report-settings`, { data: { cadence: 'daily' } }))
  await page.goto(`/projects/${project.id}/daily`)
  // The focus a look draws: its outline (style and width, when it draws one) and its shadow (a ring).
  // Read once its change has ended: a button's outline goes to its width in a moment, from the browser's own 3px.
  const focusStyle = (locator: Locator) =>
    locator.evaluate(async (el) => {
      await Promise.allSettled(el.getAnimations().map((a) => a.finished))
      const s = getComputedStyle(el)
      return {
        outline: s.outlineStyle === 'none' ? 'none' : `${s.outlineStyle} ${s.outlineWidth}`,
        shadow: s.boxShadow,
      }
    })
  const broken: string[] = []
  for (const scheme of SCHEMES)
    for (const look of LOOKS) {
      await applyLook(page, look, scheme)
      const calendar = calendarOf(page)
      const label = `${look} ${scheme}`
      const todayButton = calendar.getByRole('button', { name: new RegExp(`^${named(today)}: `) })
      const nextMonth = calendar.getByRole('button', { name: 'Go to the Next Month' })
      // Today at rest, before any focus: a focus ring must be what differs from it.
      const resting = await focusStyle(todayButton)
      // Tab from the next-month button lands on the day the grid keeps in the tab order: today.
      await nextMonth.focus()
      for (let i = 0; i < 6; i++) {
        if (await todayButton.evaluate((el) => el === document.activeElement)) break
        await page.keyboard.press('Tab')
      }
      await expect(todayButton, label).toBeFocused()
      const onToday = await focusStyle(todayButton)
      // Shift+Tab goes back to the next-month button, focused by the keyboard too: its focus is the look's
      // own for a button, and today's must be the same (a day's mark must not take the outline).
      await page.keyboard.press('Shift+Tab')
      await expect(nextMonth, label).toBeFocused()
      const onButton = await focusStyle(nextMonth)
      const drawn = onToday.shadow !== resting.shadow || onToday.outline !== resting.outline
      if (!drawn || onToday.outline !== onButton.outline)
        broken.push(
          `${label}: today ${JSON.stringify(onToday)}, next-month button ${JSON.stringify(onButton)}`,
        )
    }
  // Every look is read before the verdict, so a failure names each look it breaks.
  expect(broken, "focus on today's day is not the look's focus in these looks").toEqual([])
})

/**
 * Today's mark as the browser paints it: the [data-today-mark] child element's box and its top border
 * (style and width), and the contrast of its colour (its opacity included), composited over the fill of
 * the button it sits on (or the first opaque surface above the button when the day has no fill), against
 * that surface. Colours go through a canvas, so any colour syntax the page uses (oklch, color-mix) reads the same.
 */
async function todayMark(button: Locator) {
  return button.evaluate((el) => {
    const child = el.querySelector('[data-today-mark]')
    if (!(child instanceof HTMLElement))
      return {
        displayed: false,
        position: 'missing',
        covers: false,
        style: 'missing',
        width: 0,
        color: '',
        contrast: 0,
      }
    const s = getComputedStyle(child)
    const ctx = document.createElement('canvas').getContext('2d')
    if (!ctx) throw new Error('no canvas')
    // [r, g, b, alpha 0..1] of a CSS colour.
    const rgba = (color: string): number[] => {
      ctx.clearRect(0, 0, 1, 1)
      ctx.fillStyle = color
      ctx.fillRect(0, 0, 1, 1)
      const d = ctx.getImageData(0, 0, 1, 1).data
      return [d[0], d[1], d[2], d[3] / 255]
    }
    // The surface: every background from the button up to the first opaque one, painted bottom up.
    const layers: number[][] = []
    for (let node: Element | null = el; node; node = node.parentElement) {
      const c = rgba(getComputedStyle(node).backgroundColor)
      if (c[3] > 0) layers.push(c)
      if (c[3] === 1) break
    }
    let surface = [255, 255, 255]
    for (const c of layers.reverse()) surface = [0, 1, 2].map((i) => c[i] * c[3] + surface[i] * (1 - c[3]))
    const mark = rgba(s.borderTopColor)
    mark[3] *= parseFloat(s.opacity)
    const over = [0, 1, 2].map((i) => mark[i] * mark[3] + surface[i] * (1 - mark[3]))
    const lum = (rgb: number[]) => {
      const [r, g, b] = rgb.map((v) => {
        const c = v / 255
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
      })
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    const a = lum(over)
    const b = lum(surface)
    // A mark that is hidden, or not sized to the day, paints nothing or a sliver, yet its border reads the same.
    const box = el.getBoundingClientRect()
    const own = child.getBoundingClientRect()
    const bw = parseFloat(s.borderTopWidth)
    const covers =
      parseFloat(s.width) + 2 * bw >= box.width - 2 && parseFloat(s.height) + 2 * bw >= box.height - 2
    return {
      displayed: s.display !== 'none' && own.width > 0 && own.height > 0,
      position: s.position,
      covers,
      style: s.borderTopStyle,
      width: parseFloat(s.borderTopWidth),
      color: s.borderTopColor,
      contrast: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05),
    }
  })
}

/**
 * The legend's counts are the marks the grid shows: one per day, in the month on show, whatever the
 * cadence (a weekly report marks its seven days, so its week counts seven).
 */
async function expectCountsToMatchMarks(page: Page) {
  const calendar = calendarOf(page)
  await expect(legendOf(page).first()).toHaveText(/^done\d+$/)
  const done = await calendar.locator('i[data-status="done"]').count()
  const missing = await calendar.locator('i[data-status="missing"]').count()
  await expect(legendOf(page)).toHaveText(legend(done, missing))
}

test('the counts of a daily month are the days the grid marks', async ({ page, project, human }) => {
  await ok(human.patch(`/api/projects/${project.id}/report-settings`, { data: { cadence: 'daily' } }))
  trackSince(project.id, lastMonth)
  await report(human, project.id, monday, 'Monday shipped the parser.')
  await page.goto(`/projects/${project.id}/daily`)
  await expectCountsToMatchMarks(page)
  await calendarOf(page).getByRole('button', { name: 'Go to the Previous Month' }).click()
  await expectCountsToMatchMarks(page)
})

test('the counts of a weekly month are the days the grid marks, not the weeks', async ({
  page,
  project,
  human,
}) => {
  await ok(
    human.patch(`/api/projects/${project.id}/report-settings`, { data: { cadence: 'weekly', weekday: 5 } }),
  )
  trackSince(project.id, shiftDate(monday, -7))
  await report(human, project.id, monday, 'The week of the parser.')
  await page.goto(`/projects/${project.id}/daily`)
  await expectCountsToMatchMarks(page)
  await calendarOf(page).getByRole('button', { name: 'Go to the Previous Month' }).click()
  await expectCountsToMatchMarks(page)
  await expect(legendOf(page).first()).toHaveText('done7')
})

test('keyboard focus reaches a day and draws its ring', async ({ page, project, human }) => {
  await ok(human.patch(`/api/projects/${project.id}/report-settings`, { data: { cadence: 'daily' } }))
  trackSince(project.id, lastMonth)
  await page.goto(`/projects/${project.id}/daily`)
  const calendar = calendarOf(page)
  await expect(calendar.getByRole('grid')).toBeVisible()
  await calendar.getByRole('button', { name: 'Go to the Next Month' }).focus()
  let onDay = false
  for (let i = 0; i < 6 && !onDay; i++) {
    await page.keyboard.press('Tab')
    onDay = await page.evaluate(() => document.activeElement?.hasAttribute('data-day') ?? false)
  }
  expect(onDay).toBe(true)
  expect(await page.evaluate(() => getComputedStyle(document.activeElement!).boxShadow)).not.toBe('none')
})

test('the date picker starts its week on the day the report calendar beside it does', async ({
  page,
  project,
  human,
}) => {
  await ok(human.patch(`/api/projects/${project.id}/report-settings`, { data: { cadence: 'daily' } }))
  await page.goto(`/projects/${project.id}/daily`)
  const first = (scope: Locator) => scope.getByRole('columnheader', { includeHidden: true }).first()
  const reports = page.getByRole('region', { name: 'Report calendar' })
  await expect(first(reports)).toHaveText('Mo')
  await page.getByRole('button', { name: /^\w{3}, \w{3} \d+, \d{4}$/ }).click()
  await expect(first(page.locator('[data-slot=popover-content]'))).toHaveText('Mo')
})

test('the date picker calendar sits on its popover: see-through in every look, light and dark', async ({
  page,
  project,
}) => {
  test.setTimeout(3 * 60_000)
  await page.goto(`/projects/${project.id}/gallery`)
  for (const scheme of SCHEMES)
    for (const look of LOOKS) {
      await applyLook(page, look, scheme)
      await page.getByRole('button', { name: 'From', exact: true }).click()
      const popover = page.locator('[data-slot="popover-content"]')
      await expect(popover.locator('[data-slot="calendar"]'), `${look} ${scheme}`).toBeVisible()
      await expect(popover.locator('[data-slot="calendar"]'), `${look} ${scheme}`).toHaveCSS(
        'background-color',
        'rgba(0, 0, 0, 0)',
      )
      await expect(popover, `${look} ${scheme}`).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
      await page.keyboard.press('Escape')
    }
})

/** The corners of a day button: top-left, top-right, bottom-right, bottom-left. */
const cornersOf = (locator: Locator) =>
  locator.evaluate((el) => {
    const s = getComputedStyle(el)
    return [
      s.borderTopLeftRadius,
      s.borderTopRightRadius,
      s.borderBottomRightRadius,
      s.borderBottomLeftRadius,
    ]
  })

/**
 * A selected day keeps the corners of an ordinary day, wherever its row starts or ends. The clock is pinned
 * (the day the calendar calls today): a Monday starts a row and a Sunday ends one (the week starts on Monday),
 * and a Wednesday is neither, so only the first two can show a row's edge rule. The last case picks a Monday
 * by click from another day, so the edge is the selection's, not today's.
 */
const SELECTED_DAYS = [
  {
    name: 'today is a Monday, which starts its row',
    now: '2026-12-21',
    day: '2026-12-21',
    cadence: 'daily',
    looks: 'every',
  },
  {
    name: 'today is a Sunday, which ends its row',
    now: '2026-12-20',
    day: '2026-12-20',
    cadence: 'daily',
    looks: 'every',
  },
  {
    name: 'today is a Wednesday, which is neither edge',
    now: '2026-12-23',
    day: '2026-12-23',
    cadence: 'daily',
    looks: 'plain',
  },
  {
    name: 'the 1st of a month is a Monday',
    now: '2027-02-01',
    day: '2027-02-01',
    cadence: 'daily',
    looks: 'plain',
  },
  {
    name: 'a weekly report on a Monday',
    now: '2026-12-21',
    day: '2026-12-21',
    cadence: 'weekly',
    looks: 'plain',
  },
  {
    name: 'a Monday picked from a Wednesday',
    now: '2026-12-23',
    day: '2026-12-14',
    cadence: 'daily',
    looks: 'plain',
  },
] as const

for (const c of SELECTED_DAYS)
  test(`a selected day keeps the corners of an ordinary day in every look: ${c.name}`, async ({
    page,
    project,
    human,
  }) => {
    test.setTimeout(4 * 60_000)
    await page.clock.setFixedTime(new Date(`${c.now}T12:00:00`))
    await ok(human.patch(`/api/projects/${project.id}/report-settings`, { data: { cadence: c.cadence } }))
    await page.goto(`/projects/${project.id}/daily`)
    const failing: string[] = []
    // Every look where the look can change a corner (the edge days that failed); the other days read the
    // plain look in both schemes, which keeps the run short: the rule is the same selector on each.
    for (const scheme of SCHEMES)
      for (const look of c.looks === 'every' ? LOOKS : ['plain']) {
        await applyLook(page, look, scheme)
        const label = `${look} ${scheme}`
        const selected = calendarOf(page).getByRole('button', { name: new RegExp(`^${named(c.day)}: `) })
        if (c.day !== c.now) await selected.click()
        await expect(selected, label).toHaveAttribute('data-selected-single', 'true')
        const ordinary = calendarOf(page)
          .locator('button[data-day]:not([data-today]):not([data-selected-single="true"])')
          .first()
        // The corners are read again until they settle: a re-render between the lookup and the read leaves
        // them empty for a moment, and the last reading is what a look that never settles reports.
        const compare = async () => {
          const mine = await cornersOf(selected)
          const other = await cornersOf(ordinary)
          const same = mine.every(Boolean) && mine.join() === other.join()
          return same ? 'same' : `${mine.join(' ')} against ${other.join(' ')}`
        }
        const verdict = await expect
          .poll(compare, { timeout: 5_000 })
          .toBe('same')
          .then(() => 'same')
          .catch(() => compare())
        if (verdict !== 'same') failing.push(`${label}: ${verdict}`)
      }
    expect(failing, 'a selected day rounds its corners differently from an ordinary day').toEqual([])
  })
