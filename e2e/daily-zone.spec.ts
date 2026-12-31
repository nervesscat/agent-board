import { wallClock } from '#/lib/boardClock'
import { expect, ok, test, tooltip } from './fixtures'

// Kiritimati is a day ahead of Samoa, so whatever zone the board runs in, one of them is on another day than it.
const boardZone = Intl.DateTimeFormat().resolvedOptions().timeZone
const now = new Date()
const boardDay = wallClock(now, boardZone).day
const away = ['Pacific/Kiritimati', 'Pacific/Pago_Pago'].find(
  (zone) => wallClock(now, zone).day !== boardDay,
)!

test.describe('on a device in another time zone', () => {
  test.use({ timezoneId: away })

  test("Daily opens on the board's day, with its hours, and says so", async ({ page, human, project }) => {
    await ok(human.post('/api/tickets', { data: { projectId: project.id, title: 'Written just now' } }))
    const asked: string[] = []
    page.on('request', (req) => {
      if (req.url().includes('/api/daily?')) asked.push(new URL(req.url()).searchParams.get('date') ?? '')
    })
    await page.goto(`/projects/${project.id}/daily`)
    await expect.poll(() => asked.at(-1), { timeout: 15_000 }).toBe(boardDay)
    await expect(page.getByRole('region', { name: 'Activity' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Next day' })).toBeDisabled()
    const said = page.getByText(/^Board time /)
    await said.hover()
    await expect(tooltip(page)).toContainText('another time zone')
  })
})

test('on a device in the same time zone Daily says nothing about the clock', async ({ page, project }) => {
  await page.goto(`/projects/${project.id}/daily`)
  await expect(page.getByRole('heading', { name: 'Daily' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Next day' })).toBeDisabled()
  await expect(page.getByText(/^Board time /)).toHaveCount(0)
})
