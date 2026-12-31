import { expect, test } from './fixtures'

// A row of tabs wider than a phone fades on the side that holds more, so a tab out of sight is not missed. Run on
// the built board: the build once wrote a duration of 0s, and the row faded where nothing was hidden.
test.use({ viewport: { width: 320, height: 640 } })

test('a row of tabs fades on the side that hides more', async ({ page, api, project }) => {
  const ticket = await api.ticket({ title: 'Many tabs, little room' })
  await page.goto(`/projects/${project.id}/features/${ticket.id}`)
  const row = page.locator('.edge-fade', { has: page.getByRole('tablist', { name: 'Sections' }) })
  await expect(row).toBeVisible()
  // Wider than its room, whatever tabs this ticket has.
  await row.evaluate((e) => (e.style.maxWidth = '8rem'))
  const fades = () =>
    row.evaluate((e) => {
      const style = getComputedStyle(e)
      return [style.getPropertyValue('--rail-fade-start'), style.getPropertyValue('--rail-fade-end')]
    })
  await expect.poll(fades).toEqual(['0px', '24px'])
  await row.evaluate((e) => e.scrollTo({ left: e.scrollWidth, behavior: 'instant' }))
  await expect.poll(fades).toEqual(['24px', '0px'])
})
