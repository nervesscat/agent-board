import { localDate } from '#/lib/format'
import { expect, test } from './fixtures'

// The page's clock is set to a time just before midnight, then moved past it: its timers run on, and the
// window's clock is what the page reads for its day.
const beforeMidnight = new Date(2026, 11, 21, 23, 58)
const pastMidnight = new Date(2026, 11, 22, 0, 5)

test('a Daily page with no date in its address moves on to the new day when it is left open past midnight', async ({
  page,
  project,
}) => {
  const today = localDate(beforeMidnight)
  const tomorrow = localDate(pastMidnight)
  const asked: string[] = []
  page.on('request', (req) => {
    if (req.url().includes('/api/daily?')) asked.push(new URL(req.url()).searchParams.get('date') ?? '')
  })
  await page.clock.install({ time: beforeMidnight })
  await page.goto(`/projects/${project.id}/daily`)
  await expect.poll(() => asked.at(-1), { timeout: 15_000 }).toBe(today)
  // Past midnight, and the page's next minute-long tick comes.
  await page.clock.setFixedTime(pastMidnight)
  await page.clock.runFor(60_000)
  await expect.poll(() => asked.at(-1), { timeout: 15_000 }).toBe(tomorrow)
})

test('a Daily page whose address names a day keeps that day past midnight', async ({ page, project }) => {
  const today = localDate(beforeMidnight)
  const asked: string[] = []
  page.on('request', (req) => {
    if (req.url().includes('/api/daily?')) asked.push(new URL(req.url()).searchParams.get('date') ?? '')
  })
  await page.clock.install({ time: beforeMidnight })
  await page.goto(`/projects/${project.id}/daily?date=${today}`)
  await expect.poll(() => asked.at(-1), { timeout: 15_000 }).toBe(today)
  const seen = asked.length
  await page.clock.setFixedTime(pastMidnight)
  await page.clock.runFor(60_000)
  // Coming back to the window refetches what the page shows: those requests are the ones that must keep the day.
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect.poll(() => asked.length, { timeout: 15_000 }).toBeGreaterThan(seen)
  expect(asked.slice(seen).every((day) => day === today)).toBe(true)
})
