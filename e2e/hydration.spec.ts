import type { Project } from '#/lib/api'
import { expect, ok, test } from './fixtures'

const MISMATCH = /#418|Hydration failed|did not match the client/

// On a slow connection a page's own code can arrive after the project it draws has answered. What the browser
// draws first must still be what the server drew (nothing of the project), or React throws the page away and
// draws it again: a flash, and the focus and what was typed go with it.
for (const { name, path, heading } of [
  { name: 'Team', path: 'agents', heading: 'Team' },
  { name: 'Instructions', path: 'instructions', heading: 'Instructions' },
])
  for (const [late, chunks] of [
    ['its own code', new RegExp(`/assets/projects\\._id\\.${path}-[^/]*\\.js$`)],
    ['every page of the project', /\/assets\/projects\._id[^/]*\.js$/],
  ] as const)
    test(`${name} is drawn once when ${late} arrives after the project`, async ({ page, project }) => {
      const mismatches: string[] = []
      page.on('pageerror', (error) => MISMATCH.test(error.message) && mismatches.push(error.message))
      let held = 0
      await page.route(chunks, async (route) => {
        held++
        await new Promise((resolve) => setTimeout(resolve, 1000))
        await route.continue()
      })
      await page.goto(`/projects/${project.id}/${path}`)
      // Only hydrated elements carry React's props.
      await page.waitForFunction((text) => {
        const title = Array.from(document.querySelectorAll('h1')).find((h) => h.textContent?.trim() === text)
        return title !== undefined && Object.keys(title).some((key) => key.startsWith('__reactProps$'))
      }, heading)
      expect(held, 'the page has code of its own to wait for').toBeGreaterThan(0)
      expect(mismatches).toEqual([])
    })

test('Previews opened on a stage, as a reload opens it, is drawn once', async ({ page, project }) => {
  const mismatches: string[] = []
  page.on('pageerror', (error) => MISMATCH.test(error.message) && mismatches.push(error.message))
  for (const stage of ['_all', 'review']) {
    await page.goto(`/projects/${project.id}/previews?stage=${stage}`)
    await expect(page.locator('main').getByRole('combobox', { name: 'Stage' })).toBeVisible()
  }
  expect(mismatches).toEqual([])
})

test('the board of a project with no code is drawn once, under its own name', async ({ page, human }) => {
  const mismatches: string[] = []
  page.on('pageerror', (error) => MISMATCH.test(error.message) && mismatches.push(error.message))
  const music = await ok<Project>(
    human.post('/api/projects', { data: { name: `Studio ${Date.now()}`, kinds: ['music'] } }),
  )
  // The server names it as a project with code, for it has not read the project; the browser may know better at once.
  await page.goto(`/projects/${music.id}/features`)
  await expect(page.getByRole('heading', { level: 1, name: 'Ongoing tracks' })).toBeVisible()
  expect(mismatches).toEqual([])
})
