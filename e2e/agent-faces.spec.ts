import type { Page } from '@playwright/test'

import { expect, expectTooltip, ok, test } from './fixtures'
import { png } from './files'
import { record } from './workTimeline'

/** An agent's face on the Team page: the 20 characters to pick from, or a picture of one's own. */

interface Agent {
  id: number
  name: string
  character: string
  avatarUrl: string | null
}

const face = (page: Page, name: string) => page.getByRole('button', { name: `Change the face of ${name}` })
const shown = (page: Page, name: string) => face(page, name).locator('img')

test('every agent has its own character; another is one press away, by keyboard too, and shows on its ticket', async ({
  page,
  project,
  human,
}) => {
  const add = (name: string) =>
    ok<Agent>(human.post(`/api/projects/${project.id}/agents`, { data: { name } }))
  const [painter, tester] = [await add('painter'), await add('tester')]
  expect([painter.character, tester.character]).toEqual(['die', 'ball'])
  const ticket = await ok<{ id: number }>(
    human.post(`/api/projects/${project.id}/tickets`, { data: { title: 'Paint it', assignee: 'painter' } }),
  )

  await record(human, project, ticket.id, { kind: 'span_start', phase: 'build', agent: 'painter' })

  await page.goto(`/projects/${project.id}/agents`)
  await expect(shown(page, 'painter')).toHaveAttribute('data-character', 'die')
  await expect(shown(page, 'tester')).toHaveAttribute('data-character', 'ball')

  await face(page, 'painter').click()
  const list = page.getByRole('listbox', { name: 'Characters' })
  await expect(list.getByRole('option')).toHaveCount(20)
  await expect(list.getByRole('option', { name: 'Die' })).toHaveAttribute('aria-selected', 'true')
  await expect(list.getByRole('option', { name: 'Ball (used by tester)' })).toBeVisible()
  await list.getByRole('option', { name: 'Cat' }).click()
  await expect(list).toBeHidden()
  await expect(shown(page, 'painter')).toHaveAttribute('data-character', 'cat')

  // By keyboard: it opens on the current one, the arrows move, Enter picks.
  await face(page, 'painter').focus()
  await page.keyboard.press('Enter')
  await expect(list.getByRole('option', { name: 'Cat' })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(list.getByRole('option', { name: 'House' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(shown(page, 'painter')).toHaveAttribute('data-character', 'house')

  await page.goto(`/projects/${project.id}/features/${ticket.id}`)
  await expect(page.locator('#assignee img')).toHaveAttribute('data-character', 'house')
  await expect(page.getByTestId('agent-label').locator('img')).toHaveAttribute('data-character', 'house')
})

test('a picture of your own takes the place of the character, and Undo brings it back', async ({
  page,
  project,
  human,
}) => {
  await ok(human.post(`/api/projects/${project.id}/agents`, { data: { name: 'painter' } }))
  await page.goto(`/projects/${project.id}/agents`)
  await face(page, 'painter').click()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Choose a picture' }).click()
  await (await chooser).setFiles({ name: 'me.png', mimeType: 'image/png', buffer: png(8, [220, 40, 40]) })
  await expect(shown(page, 'painter')).toHaveAttribute('src', /\/api\/uploads\/\d+/)
  const own = await shown(page, 'painter').getAttribute('src')

  // On a phone the 20 fit, and the picture is marked as the one in use.
  await page.setViewportSize({ width: 390, height: 844 })
  await face(page, 'painter').click()
  const list = page.getByRole('listbox', { name: 'Characters' })
  await expect(page.getByRole('img', { name: 'Your picture' })).toBeVisible()
  await expect(list.locator('[aria-selected="true"]')).toHaveCount(0)
  for (const option of await list.getByRole('option').all()) await expect(option).toBeInViewport({ ratio: 1 })
  await list.getByRole('option', { name: 'Star' }).click()
  await expect(shown(page, 'painter')).toHaveAttribute('data-character', 'star')

  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(shown(page, 'painter')).toHaveAttribute('src', own!)
})

test('the 3D comes when a character is pointed at, never with the page, nor without a graphics card or with reduced motion', async ({
  browser,
  project,
  human,
}) => {
  await ok(human.post(`/api/projects/${project.id}/agents`, { data: { name: 'painter' } }))
  const CARD = 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060, OpenGL 4.5)'
  const NO_CARD = 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device), SwiftShader driver)'
  /** How often the 3D was fetched: with the page, and once its agent was pointed at. */
  const fetched = async (card: string, reducedMotion: 'reduce' | 'no-preference') => {
    const context = await browser.newContext({ reducedMotion })
    const page = await context.newPage()
    // Whether there is a card is the browser's answer to this one question.
    await page.addInitScript((name) => {
      const own = HTMLCanvasElement.prototype.getContext
      HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, o?: object) {
        const asks = (o as WebGLContextAttributes | undefined)?.failIfMajorPerformanceCaveat
        if (asks) return { getExtension: () => null, getParameter: () => name } as never
        return own.call(this, kind as '2d', o)
      } as typeof own
    }, card)
    let scripts = 0
    // Not answered: this is about when it is asked for, and drawing it on the processor is slow.
    await page.route(/\/assets\/stage-[^/]*\.js$/, (route) => {
      scripts++
      return route.abort()
    })
    await page.goto(`/projects/${project.id}/agents`)
    await expect(shown(page, 'painter')).toHaveAttribute('data-character', 'die')
    await expect(page.getByRole('heading', { name: 'Team' })).toBeVisible()
    const withPage = scripts
    await face(page, 'painter').hover()
    await expectTooltip(face(page, 'painter'), 'Change the face of painter')
    if (card === CARD && reducedMotion === 'no-preference')
      await expect.poll(() => scripts).toBeGreaterThan(0)
    // The picture is there whatever became of the 3D.
    await expect(shown(page, 'painter')).toBeVisible()
    await context.close()
    return [withPage, scripts > 0]
  }
  expect(await fetched(CARD, 'no-preference')).toEqual([0, true])
  expect(await fetched(NO_CARD, 'no-preference')).toEqual([0, false])
  expect(await fetched(CARD, 'reduce')).toEqual([0, false])
})

test('faces chosen in a hurry on a slow connection: the last one stays, Undo is still offered, and a failed one goes back', async ({
  page,
  project,
  human,
}) => {
  const file = await ok<{ id: number }>(
    human.post('/api/uploads', {
      data: { name: 'me.png', base64: png(8, [40, 40, 220]).toString('base64') },
    }),
  )
  const agent = await ok<Agent>(
    human.post(`/api/projects/${project.id}/agents`, { data: { name: 'painter', avatarId: file.id } }),
  )
  const stored = async () =>
    (await ok<Agent[]>(human.get(`/api/projects/${project.id}/agents`))).find((a) => a.id === agent.id)!
  const pick = async (name: string) => {
    await face(page, 'painter').click()
    await page.getByRole('option', { name }).click()
  }
  let saves: 'slow' | 'lost' = 'slow'
  await page.route(`**/api/agents/${agent.id}`, async (route) => {
    if (saves === 'lost') return route.abort()
    await new Promise((resolve) => setTimeout(resolve, 700))
    return route.continue()
  })
  await page.goto(`/projects/${project.id}/agents`)

  // Two picks over the picture, the second before the first is saved.
  await pick('Cat')
  await expect(shown(page, 'painter')).toHaveAttribute('data-character', 'cat')
  await pick('Star')
  await expect(shown(page, 'painter')).toHaveAttribute('data-character', 'star')
  const undo = page.getByRole('button', { name: 'Undo' })
  await expect(undo).toBeVisible()
  await expect.poll(async () => (await stored()).character).toBe('star')
  await expect(shown(page, 'painter')).toHaveAttribute('data-character', 'star')

  // Undone while the agent is being edited: saving something else in the form leaves the picture that came back.
  await page.getByRole('button', { name: 'Edit' }).click()
  await undo.click()
  await expect.poll(async () => (await stored()).avatarUrl).toBe(`/api/uploads/${file.id}`)
  await page.getByRole('textbox', { name: 'Instructions' }).fill('Paints the screens.')
  await page.getByRole('button', { name: 'Save' }).click()
  // The form has a face to press too, of the same name: go on once it has gone.
  await expect(page.getByRole('button', { name: 'Edit' })).toBeVisible()
  await expect(shown(page, 'painter')).toHaveAttribute('src', /\/api\/uploads\/\d+/)
  expect((await stored()).avatarUrl).toBe(`/api/uploads/${file.id}`)

  // A character picked while a picture is on its way: the picture gives way.
  let arrive = () => {}
  const held = new Promise<void>((resolve) => (arrive = resolve))
  await page.route(/\/api\/uploads(\?|$)/, async (route) => {
    await held
    return route.continue()
  })
  await face(page, 'painter').click()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Choose a picture' }).click()
  await (await chooser).setFiles({ name: 'late.png', mimeType: 'image/png', buffer: png(8, [220, 40, 40]) })
  await pick('Heart')
  await expect.poll(async () => (await stored()).character).toBe('heart')
  const uploaded = page.waitForResponse((r) => /\/api\/uploads(\?|$)/.test(r.url()))
  arrive()
  await uploaded
  await expect(face(page, 'painter')).toHaveAttribute('aria-busy', 'false')
  await expect(shown(page, 'painter')).toHaveAttribute('data-character', 'heart')
  expect((await stored()).avatarUrl).toBeNull()

  // A change the board never gets: the face goes back, and says so.
  saves = 'lost'
  await page.route(`**/api/projects/${project.id}`, (route) => route.abort())
  await pick('Car')
  await expect(shown(page, 'painter')).toHaveAttribute('data-character', 'heart')
})
